// Whether a run keeps the Mac from idle-sleeping. Pi runs in RPC mode against a loopback stand-in
// for the Anthropic API whose answer takes a few seconds, with extensions/keep-awake loaded. While
// the answer streams, `pmset -g assertions` must list a PreventUserIdleSystemSleep held for this
// Pi; once the run has settled, none. No sleep needed, no network, no Pi session or setting of
// yours: a temp agent dir, session dir and cwd.
//
//   node modules/home/programs/pi/tests/keep-awake.mjs
//
// Why: macOS idle-sleeps a minute after the display turns off (System Sleep Timer 1, since Dec 2).
// Asleep, the Claude Code stream dies, pi-claude-code's 180 s event timer fires on waking, and a
// zero-token "Incomplete Claude Code response" can end the run. Before Dec 2 the Mac never slept.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const extension = path.join(here, "../extensions/keep-awake/index.ts");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The answer: a text block, then nothing for STALL_MS, then the end.
const STALL_MS = 4000;
const server = http.createServer(async (req, res) => {
	for await (const _ of req);
	const ev = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
	res.writeHead(200, { "content-type": "text/event-stream" });
	ev("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "fake-1", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
	ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
	ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "working" } });
	await sleep(STALL_MS);
	ev("content_block_stop", { index: 0 });
	ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
	ev("message_stop", {});
	res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keep-awake-"));
const agentDir = path.join(tmp, "agent");
fs.mkdirSync(agentDir);
fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "fake", defaultModel: "fake-1", quietStartup: true }));
fs.writeFileSync(
	path.join(agentDir, "models.json"),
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

// The idle-sleep assertions held for this Pi: by Pi itself, or by a caffeinate waiting on it.
function heldFor(piPid) {
	const out = execFileSync("pmset", ["-g", "assertions"], { encoding: "utf8" });
	const holders = new Set([...out.matchAll(/pid (\d+)\([^)]*\): \[[^\]]*\] [\d:]+ PreventUserIdleSystemSleep/g)].map((m) => Number(m[1])));
	return [...holders].filter((pid) => {
		if (pid === piPid) return true;
		try {
			const line = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], { encoding: "utf8" }).trim();
			const [ppid] = line.split(/\s+/);
			return Number(ppid) === piPid || line.includes("-w " + piPid);
		} catch {
			return false;
		}
	});
}

const args = ["--mode", "rpc", "--agent-dir", agentDir, "--session-dir", path.join(tmp, "sessions"), "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-mcp", "--offline"];
if (fs.existsSync(extension)) args.push("-e", extension);
const until = async (cond, ms) => {
	const end = Date.now() + ms;
	while (!cond() && Date.now() < end) await sleep(100);
	return cond();
};

// end: "settle" lets the answer finish, "abort" is Esc mid-answer, "kill" is SIGKILL mid-answer.
async function run(end) {
	const pi = spawn("pi", args, { cwd: tmp, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PI_OFFLINE: "1" } });
	let stderr = "";
	pi.stderr.on("data", (d) => (stderr += d));
	const seen = { started: false, settled: false };
	let buf = "";
	pi.stdout.on("data", (d) => {
		buf += d;
		let i;
		while ((i = buf.indexOf("\n")) >= 0) {
			const line = buf.slice(0, i);
			buf = buf.slice(i + 1);
			try {
				const ev = JSON.parse(line);
				if (ev.type === "agent_start") seen.started = true;
				if (ev.type === "agent_settled") seen.settled = true;
			} catch {}
		}
	});
	const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
	const r = { before: heldFor(pi.pid) };
	send({ type: "prompt", message: "Say something." });
	if (!(await until(() => seen.started, 20_000))) throw new Error("the run never started: " + stderr.slice(-2000));
	await sleep(STALL_MS / 2);
	r.during = heldFor(pi.pid);
	if (end === "abort") send({ type: "abort" });
	if (end === "kill") pi.kill("SIGKILL");
	else await until(() => seen.settled, 20_000);
	await sleep(1000);
	r.settled = seen.settled;
	r.after = heldFor(pi.pid);
	pi.kill();
	await sleep(500);
	r.afterExit = heldFor(pi.pid);
	return r;
}

const checks = [];
for (const end of ["settle", "abort", "kill"]) {
	const r = await run(end);
	checks.push(
		[end + ": before the run, no assertion", r.before.length === 0],
		[end + ": while the answer streams, an idle-sleep assertion for this Pi", r.during.length > 0],
		[end + ": " + (end === "kill" ? "once Pi is killed" : "once the run settled") + ", none", (end === "kill" || r.settled) && r.after.length === 0],
		[end + ": after Pi exits, none", r.afterExit.length === 0],
	);
	console.log(end + " holders before/during/after/exit: " + JSON.stringify([r.before, r.during, r.after, r.afterExit]));
}
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
for (const [name, ok] of checks) console.log((ok ? "ok   " : "FAIL ") + name);
const failed = checks.some(([, ok]) => !ok);
console.log(failed ? "keep-awake FAILED" : "keep-awake passed");
process.exit(failed ? 1 : 0);
