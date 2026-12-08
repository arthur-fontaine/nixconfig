#!/usr/bin/env node
// A session whose advisor changes after its first turn (an hc worker's brief ran before its role
// turned it off) goes on: its second turn mustn't replay the first's advisor tool, and one whose
// advisor stays the same still replays its first turn's system message as it was sent (the
// cached prefix). Per scenario, two Pi runs on the claude-code provider, the second continuing the
// first's session, PI_ADVISOR=off where the advisor is off, against a loopback stand-in for
// api.anthropic.com that refuses, as the API does, a tool_addition or tool_removal naming a tool
// the request doesn't declare. Nothing reaches the API.
//
//   node advisor-replay.mjs [--pkg <pi-claude-code>] [--model claude-opus-5-5]
//
// --pkg defaults to the package built from ../pi-claude-code.nix. Pi's default tools are on: with
// tools, Claude Code adds its advisor in a system message (tool_addition), the block replayed.
// ADVISOR_REPLAY_DUMP=<file> writes the recorded requests there.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const repo = path.resolve(here, "../../../../..");
const pkg =
	opt("--pkg") ??
	execFileSync("nix", ["build", "--no-link", "--print-out-paths", "--impure", "--expr",
		`let pkgs = (builtins.getFlake "path:${repo}").inputs.nixpkgs.legacyPackages.\${builtins.currentSystem}; in import ${path.join(here, "../pi-claude-code.nix")} { inherit pkgs; }`], { encoding: "utf8" }).trim();
const model = opt("--model", "claude-opus-5-5");

const sse = (events) => events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join("");
const answer = (model) =>
	sse([
		["message_start", { message: { id: "msg_fake", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }],
		["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
		["content_block_delta", { index: 0, delta: { type: "text_delta", text: "OK" } }],
		["content_block_stop", { index: 0 }],
		["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }],
		["message_stop", {}],
	]);

// The tool names a request's tool_addition/tool_removal blocks give that it doesn't declare.
const unknownToolChanges = (body) => {
	const declared = new Set((body.tools ?? []).map((t) => t.name));
	const unknown = [];
	for (const [i, m] of (body.messages ?? []).entries()) {
		for (const [j, b] of (Array.isArray(m.content) ? m.content : []).entries()) {
			if ((b?.type === "tool_addition" || b?.type === "tool_removal") && !declared.has(b.tool?.name)) unknown.push(`messages.${i}.content.${j}: ${b.tool?.name}`);
		}
	}
	return unknown;
};

const requests = [];
const server = http.createServer(async (req, res) => {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	let body = null;
	try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
	const unknown = body?.messages ? unknownToolChanges(body) : [];
	requests.push({ url: req.url, body, unknown });
	if (unknown.length) {
		res.writeHead(400, { "content-type": "application/json", "request-id": "req_fake" });
		res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `${unknown[0].split(":")[0]}: tool_addition/tool_removal references unknown tool '${unknown[0].split(": ")[1]}'` } }));
	} else if (req.method === "POST" && /^\/v1\/messages(\?|$)/.test(req.url) && body?.stream) {
		res.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_fake" });
		res.end(answer(body.model));
	} else if (req.method === "POST" && /^\/v1\/messages/.test(req.url)) {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ id: "msg_fake", type: "message", role: "assistant", model: body?.model, content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
	} else {
		res.writeHead(200, { "content-type": "application/json" });
		res.end("{}");
	}
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const isTurn = (r) => !!r.body?.stream && Array.isArray(r.body?.messages);
const advisorAdditions = (r) => r.body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b?.type === "tool_addition" && b.tool?.name === "advisor").length;
const declaresAdvisor = (r) => (r.body.tools ?? []).some((t) => t.name === "advisor");
const hasPrompt = (r) => JSON.stringify(r.body).includes("# Advisor Tool");
const failures = [];
const results = {};

// Each scenario: the advisor in the first run, then in the second.
for (const [name, firstOn, secondOn] of [["on-off", true, false], ["off-on", false, true], ["on-on", true, true]]) {
	const work = fs.mkdtempSync(path.join(os.tmpdir(), "advisor-replay-"));
	fs.mkdirSync(path.join(work, "project/.pi"), { recursive: true });
	fs.writeFileSync(path.join(work, "project/.pi/settings.json"), JSON.stringify({ advisorModel: "fable" }));
	const run = (prompt, extraArgs, on) =>
		new Promise((resolve) => {
			const pi = spawn("pi", ["-p", "--approve", "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates",
				"-e", path.join(pkg, "src/index.ts"), "--provider", "claude-code", "--model", model, "--thinking", "low", "--session-dir", path.join(work, "sessions"), ...extraArgs, prompt],
				{ cwd: path.join(work, "project"), env: { ...process.env, PI_CLAUDE_CODE_UPSTREAM_URL: `http://127.0.0.1:${port}`, ...(on ? {} : { PI_ADVISOR: "off" }) }, stdio: ["ignore", "pipe", "pipe"] });
			let output = "";
			pi.stdout.on("data", (d) => (output += d));
			pi.stderr.on("data", (d) => (output += d));
			const timer = setTimeout(() => pi.kill("SIGTERM"), 180_000);
			pi.on("close", (code) => { clearTimeout(timer); resolve({ code, output: output.trim().slice(-300) }); });
		});
	const start = requests.length;
	const first = await run("Reply with one word: OK.", [], firstOn);
	const firstTurns = requests.slice(start).filter(isTurn);
	const mid = requests.length;
	const second = await run("Again, one word.", ["--continue"], secondOn);
	const secondTurns = requests.slice(mid).filter(isTurn);
	fs.rmSync(work, { recursive: true, force: true });

	const fail = (what) => failures.push(`${name}: ${what}`);
	const t1 = firstTurns.at(-1), t2 = secondTurns.at(-1);
	results[name] = { first: { exit: first.code, advisorAdditions: t1 && advisorAdditions(t1) }, second: { exit: second.code, unknown: secondTurns.flatMap((r) => r.unknown), advisorAdditions: t2 && advisorAdditions(t2), declaresAdvisor: t2 && declaresAdvisor(t2), prompt: t2 && hasPrompt(t2), answer: second.output.slice(-160) } };
	if (first.code !== 0 || !t1) { fail(`the first run failed (exit ${first.code}): ${first.output}`); continue; }
	// The first turn must have the advisor as the scenario says, or the check proves nothing.
	if (firstOn !== advisorAdditions(t1) > 0) fail(`the first turn ${firstOn ? "didn't add" : "added"} the advisor tool`);
	if (!t2) { fail(`the second run sent no turn (exit ${second.code}): ${second.output}`); continue; }
	for (const u of t2.unknown) fail(`the second turn names a tool it doesn't declare (${u})`);
	if (second.code !== 0) fail(`the second run failed (exit ${second.code}): ${second.output}`);
	if (declaresAdvisor(t2) !== secondOn) fail(`the second turn ${secondOn ? "doesn't declare" : "declares"} the advisor`);
	if (advisorAdditions(t2) !== (secondOn ? 1 : 0)) fail(`the second turn adds the advisor ${advisorAdditions(t2)} times`);
	if (hasPrompt(t2) !== secondOn) fail(`the second turn ${secondOn ? "lacks" : "carries"} the advisor prompt`);
	// Unchanged advisor: the first turn's system message goes out again as it was sent.
	if (firstOn === secondOn && JSON.stringify(t2.body.messages[1]) !== JSON.stringify(t1.body.messages[1])) fail("the second turn doesn't replay the first turn's system message as sent");
}
server.close();
if (process.env.ADVISOR_REPLAY_DUMP) fs.writeFileSync(process.env.ADVISOR_REPLAY_DUMP, JSON.stringify(requests));
console.log(JSON.stringify({ pkg, model, ...results }));
for (const f of failures) console.error("advisor-replay: " + f);
process.exit(failures.length ? 1 : 0);
