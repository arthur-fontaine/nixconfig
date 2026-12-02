// When a steer reaches the model. Pi runs in RPC mode against a loopback stand-in for the
// Anthropic API that answers the first request with a scripted tool call and every later one with
// "ok"; a steer goes in while the call runs, and the check times it from then to the first request
// that carries it. No network, no API cost, no Pi session or setting of yours: a temp agent dir,
// session dir and cwd, and no extension but early-steer (when it exists).
//
//   node modules/home/programs/pi/tests/steer-latency.mjs
//
// steeringMode is read from default.nix, as rebuild would set it.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const here = path.dirname(fileURLToPath(import.meta.url));
const extension = path.join(here, "../extensions/early-steer/index.ts");
const steeringMode = /steeringMode = "([^"]+)"/.exec(fs.readFileSync(path.join(here, "../default.nix"), "utf8"))?.[1] ?? "one-at-a-time";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const codemode = (code) => [{ name: "codemode", input: { code } }];
const scenarios = [
	{
		name: "codemode, ten bash sleep 3, steer at 5 s",
		calls: codemode('for (let i = 0; i < 10; i++) await tools.bash({ command: "sleep 3" });\nreturn "done";'),
		send: [{ at: 5000, type: "steer", text: "STEER-A" }],
		// Claude Code would see it after the call running then (sleep 3): about 6 s.
		check: (r) => r.latency.get("STEER-A") <= 10_000 && r.noted.get("STEER-A"),
		expect: "steer within 10 s, with the note on the calls not run",
	},
	{
		name: "codemode that catches each failure, ten bash sleep 3, steer at 5 s",
		calls: codemode('let ran = 0;\nfor (let i = 0; i < 10; i++) {\n  try { await tools.bash({ command: "sleep 3" }); ran++; } catch {}\n}\nreturn "done, " + ran + " ran";'),
		send: [{ at: 5000, type: "steer", text: "STEER-F" }],
		// The script reports success: only the note tells the model calls were skipped.
		check: (r) => r.latency.get("STEER-F") <= 10_000 && r.noted.get("STEER-F"),
		expect: "steer within 10 s, with the note on the calls not run",
	},
	{
		name: "codemode, ten bash sleep 3, two steers at 5 s and 6 s",
		calls: codemode('for (let i = 0; i < 10; i++) await tools.bash({ command: "sleep 3" });\nreturn "done";'),
		send: [
			{ at: 5000, type: "steer", text: "STEER-B1" },
			{ at: 6000, type: "steer", text: "STEER-B2" },
		],
		// Claude Code drains every queued message at once: both in one request.
		check: (r) => r.latency.get("STEER-B1") <= 10_000 && r.firstRequest.get("STEER-B1") === r.firstRequest.get("STEER-B2"),
		expect: "both within 10 s, in the same request",
	},
	{
		name: "steer while the model is slow to start answering (request 2 waits 5 s), then a script",
		calls: codemode('return "first";'),
		// The answer to request 2, sent once it has waited: a script the steer must cut.
		then: { holdMs: 5000, calls: codemode('for (let i = 0; i < 10; i++) await tools.bash({ command: "sleep 3" });\nreturn "done";') },
		send: [{ at: 2000, from: "request 2", type: "steer", text: "STEER-G" }],
		check: (r) => r.latency.get("STEER-G") <= 10_000 && r.noted.get("STEER-G"),
		expect: "steer within 10 s, cutting the script that answer starts",
	},
	{
		name: "codemode, ten bash sleep 3, follow-up at 5 s",
		calls: codemode('for (let i = 0; i < 10; i++) await tools.bash({ command: "sleep 3" });\nreturn "done";'),
		send: [{ at: 5000, type: "follow_up", text: "FOLLOW-C" }],
		// A follow-up waits for the run: the script must not be cut.
		check: (r) => r.nested === 10 && r.blocked === 0,
		expect: "all 10 calls run",
	},
	{
		name: "codemode, one bash sleep 30, steer at 5 s",
		calls: codemode('await tools.bash({ command: "sleep 30" });\nreturn "done";'),
		send: [{ at: 5000, type: "steer", text: "STEER-D" }],
		// The call running holds it, as in Claude Code (which backgrounds a sleep for a person's
		// message only behind flags): informational.
		expect: "informational: about 25 s, after the running call",
	},
	{
		name: "two parallel bash sleep 15 (no codemode), steer at 5 s",
		calls: [
			{ name: "bash", input: { command: "sleep 15" } },
			{ name: "bash", input: { command: "sleep 15" } },
		],
		tools: "bash",
		send: [{ at: 5000, type: "steer", text: "STEER-E" }],
		// Claude Code waits for the whole batch too: informational.
		expect: "informational: about 10 s, after the batch",
	},
	// Remote Control, against a local fake of the service (remote-control's PI_REMOTE_CONTROL_API).
	{
		name: "Remote Control from the start, app message marked later at 5 s",
		calls: codemode('for (let i = 0; i < 10; i++) await tools.bash({ command: "sleep 3" });\nreturn "done";'),
		remoteControl: "flag",
		// The apps mark a message typed during a run `later` (c9a72e66, from the iOS app).
		send: [{ at: 5000, type: "remote", text: "RC-LATER", priority: "later" }],
		check: (r) => r.latency.get("RC-LATER") <= 10_000,
		expect: "steer within 10 s",
	},
	{
		name: "Remote Control from the start, app message without priority at 5 s",
		calls: codemode('for (let i = 0; i < 10; i++) await tools.bash({ command: "sleep 3" });\nreturn "done";'),
		remoteControl: "flag",
		send: [{ at: 5000, type: "remote", text: "RC-NEXT" }],
		check: (r) => r.latency.get("RC-NEXT") <= 10_000,
		expect: "steer within 10 s",
	},
	{
		name: "Remote Control started mid-run (/remote-control at 1 s), app message without priority at 5 s",
		calls: codemode('for (let i = 0; i < 10; i++) await tools.bash({ command: "sleep 3" });\nreturn "done";'),
		remoteControl: "command",
		send: [
			{ at: 1000, type: "prompt", text: "/remote-control" },
			{ at: 5000, type: "remote", text: "RC-MIDRUN" },
		],
		check: (r) => r.latency.get("RC-MIDRUN") <= 10_000,
		expect: "steer within 10 s",
	},
];

// ---- the fake Remote Control service: sessions, bridge, worker, and the event stream ----
const remote = { streams: new Set(), seq: 0 };
function remoteRoute(req, res, body) {
	const json = (data) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
	if (req.method === "POST" && req.url === "/v1/code/sessions") return json({ session: { id: "cse_fake" } });
	if (req.url.endsWith("/bridge")) return json({ worker_jwt: "fake", worker_epoch: 1, expires_in: 3600, api_base_url: "http://127.0.0.1:" + port });
	if (req.url.includes("/worker/events/stream")) {
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.write(": open\n\n");
		remote.streams.add(res);
		req.on("close", () => remote.streams.delete(res));
		return;
	}
	return json({});
}
function remoteSend(text, priority) {
	const payload = { type: "user", uuid: crypto.randomUUID(), session_id: "cse_fake", parent_tool_use_id: null, message: { role: "user", content: [{ type: "text", text }] }, ...(priority && { priority }) };
	const envelope = { event_id: "ev_" + ++remote.seq, sequence_num: remote.seq, payload };
	for (const stream of remote.streams) stream.write("event: client_event\ndata: " + JSON.stringify(envelope) + "\n\n");
	return remote.streams.size;
}

// ---- the stand-in for api.anthropic.com ----
function sse(res, blocks) {
	const ev = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
	res.writeHead(200, { "content-type": "text/event-stream" });
	ev("message_start", { message: { id: "msg_" + Date.now(), type: "message", role: "assistant", model: "fake-1", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
	blocks.forEach((b, index) => {
		if (b.name) {
			ev("content_block_start", { index, content_block: { type: "tool_use", id: "toolu_" + index + "_" + Date.now(), name: b.name, input: {} } });
			ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
		} else {
			ev("content_block_start", { index, content_block: { type: "text", text: "" } });
			ev("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
		}
		ev("content_block_stop", { index });
	});
	ev("message_delta", { delta: { stop_reason: blocks.some((b) => b.name) ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
	ev("message_stop", {});
	res.end();
}

let current; // { scenario, requests: [{ at, body }] }
const server = http.createServer(async (req, res) => {
	let body = "";
	for await (const chunk of req) body += chunk;
	if (req.url.startsWith("/v1/code/")) return remoteRoute(req, res, body);
	if (!current) return res.writeHead(503).end();
	current.requests.push({ at: performance.now(), body });
	const n = current.requests.length;
	const then = current.scenario.then;
	if (n === 2 && then) {
		await sleep(then.holdMs);
		return sse(res, then.calls);
	}
	sse(res, n === 1 ? current.scenario.calls : [{ text: "ok" }]);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

// ---- Pi ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "steer-latency-"));
function agentDir(name, settings) {
	const dir = path.join(tmp, name);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ defaultProvider: "fake", defaultModel: "fake-1", steeringMode, quietStartup: true, ...settings }));
	fs.writeFileSync(
		path.join(dir, "models.json"),
		JSON.stringify({
			providers: {
				fake: {
					baseUrl: "http://127.0.0.1:" + port,
					api: "anthropic-messages",
					apiKey: "fake",
					models: [{ id: "fake-1", name: "fake", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
				},
			},
		}),
	);
	return dir;
}
// As default.nix: the model sees codemode alone.
const agents = { codemode: agentDir("agent-codemode", { defaultTools: ["+codemode"], codemode: { mode: "only" } }), bash: agentDir("agent-bash", {}) };

async function run(scenario) {
	current = { scenario, requests: [] };
	const cwd = fs.mkdtempSync(path.join(tmp, "cwd-"));
	const args = ["--mode", "rpc", "--agent-dir", agents[scenario.tools ?? "codemode"], "--session-dir", path.join(tmp, "sessions"), "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-mcp", "--offline", "-e", "builtin:codemode"];
	if (fs.existsSync(extension)) args.push("-e", extension);
	const env = { ...process.env, PI_OFFLINE: "1" };
	const debugLog = path.join(tmp, "remote-control-" + Math.random().toString(36).slice(2) + ".log");
	if (scenario.remoteControl) {
		args.push("-e", path.join(here, "../extensions/remote-control/index.ts"));
		if (scenario.remoteControl === "flag") args.push("--remote-control");
		Object.assign(env, { PI_REMOTE_CONTROL_API: "http://127.0.0.1:" + port, PI_REMOTE_CONTROL_DEBUG: debugLog });
	}
	const pi = spawn("pi", args, { cwd, stdio: ["pipe", "pipe", "pipe"], env });
	let stderr = "";
	pi.stderr.on("data", (d) => (stderr += d));
	const result = { latency: new Map(), firstRequest: new Map(), noted: new Map(), nested: 0, blocked: 0, sentAt: new Map() };
	let started;
	const startedP = new Promise((r) => (started = r));
	// Runs started and settled: a message held for the end of the run starts another.
	const runs = { started: 0, settled: 0, lastEvent: performance.now() };
	let buf = "";
	pi.stdout.on("data", (d) => {
		buf += d;
		let i;
		while ((i = buf.indexOf("\n")) >= 0) {
			const line = buf.slice(0, i);
			buf = buf.slice(i + 1);
			let ev;
			try {
				ev = JSON.parse(line);
			} catch {
				continue;
			}
			if (ev.type === "tool_execution_start" && !ev.parentToolCallId) started();
			if (ev.type === "tool_execution_end" && !ev.parentToolCallId) result.toolResult = JSON.stringify(ev.result?.content ?? ev.result ?? "").slice(0, 600);
			if (ev.type === "tool_execution_start" && ev.parentToolCallId) result.nested++;
			if (ev.type === "tool_execution_end" && ev.parentToolCallId && ev.isError && /message from the user/i.test(JSON.stringify(ev.result ?? ""))) result.blocked++;
			if (ev.type === "agent_start") runs.started++;
			if (ev.type === "agent_settled") runs.settled++;
			runs.lastEvent = performance.now();
		}
	});
	const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
	send({ type: "prompt", message: "Run the scenario." });
	await Promise.race([startedP, sleep(30_000).then(() => { throw new Error("no tool call started: " + stderr.slice(-2000)); })]);
	let t0 = performance.now();
	for (const s of scenario.send) {
		if (s.from === "request 2") {
			while (current.requests.length < 2) await sleep(20);
			t0 = current.requests[1].at;
		}
		await sleep(Math.max(0, t0 + s.at - performance.now()));
		result.sentAt.set(s.text, performance.now());
		if (s.type === "remote") {
			if (remoteSend(s.text, s.priority) === 0) result.notes = "no Remote Control stream open at " + s.at + " ms";
		} else send({ type: s.type, message: s.text, ...(s.type === "prompt" && { streamingBehavior: "steer" }) });
	}
	const deadline = performance.now() + 120_000;
	while (performance.now() < deadline && !(runs.started > 0 && runs.settled >= runs.started && performance.now() - runs.lastEvent > 3000)) await sleep(200);
	pi.kill();
	await sleep(500);
	if (scenario.remoteControl && fs.existsSync(debugLog)) result.debug = fs.readFileSync(debugLog, "utf8").split("\n").filter((l) => /inbound/.test(l)).map((l) => l.replace(/^\S+ /, ""));
	for (const s of scenario.send.filter((s) => s.type !== "prompt")) {
		const i = current.requests.findIndex((r) => r.body.includes(s.text));
		result.firstRequest.set(s.text, i);
		// early-steer's line on the script's result: "[N nested calls were not run: …]".
		result.noted.set(s.text, i >= 0 && /nested calls? (was|were) not run/.test(current.requests[i].body));
		result.latency.set(s.text, i < 0 ? Infinity : current.requests[i].at - result.sentAt.get(s.text));
	}
	return result;
}

let failed = false;
console.log("steeringMode: " + steeringMode + "; early-steer: " + (fs.existsSync(extension) ? "loaded" : "absent"));
for (const scenario of scenarios.filter((s) => !process.env.ONLY || s.name.includes(process.env.ONLY))) {
	const r = await run(scenario);
	const seen = scenario.send
		.filter((s) => s.type !== "prompt")
		.map((s) => s.text + " " + (r.latency.get(s.text) === Infinity ? "never" : (r.latency.get(s.text) / 1000).toFixed(1) + " s") + " (request " + (r.firstRequest.get(s.text) + 1) + (r.noted.get(s.text) ? ", with the note" : "") + ")")
		.join(", ");
	const ok = scenario.check ? scenario.check(r) : undefined;
	if (ok === false) failed = true;
	console.log((ok === undefined ? "info " : ok ? "ok   " : "FAIL ") + " " + scenario.name + ": " + seen + "; nested calls " + r.nested + ", blocked " + r.blocked + " [" + scenario.expect + "]");
	if (r.notes) console.log("      " + r.notes);
	for (const line of r.debug ?? []) console.log("      remote-control: " + line);
	if (scenario.calls[0].name === "codemode" && r.nested === 0) console.log("      the script ran no call: " + r.toolResult);
}
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? "steer-latency FAILED" : "steer-latency passed");
process.exit(failed ? 1 : 0);
