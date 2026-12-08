#!/usr/bin/env node
// A session whose advisor goes off after its first turn (an hc worker's brief ran before its role
// turned it off) goes on: its second turn mustn't replay the first's advisor tool. Two Pi runs on
// the claude-code provider, the second continuing the first's session with PI_ADVISOR=off, against
// a loopback stand-in for api.anthropic.com that refuses, as the API does, a tool_addition or
// tool_removal naming a tool the request doesn't declare. Nothing reaches the API.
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

const work = fs.mkdtempSync(path.join(os.tmpdir(), "advisor-replay-"));
fs.mkdirSync(path.join(work, "project/.pi"), { recursive: true });
fs.writeFileSync(path.join(work, "project/.pi/settings.json"), JSON.stringify({ advisorModel: "fable" }));
const run = (prompt, extraArgs, env) =>
	new Promise((resolve) => {
		const pi = spawn("pi", ["-p", "--approve", "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates",
			"-e", path.join(pkg, "src/index.ts"), "--provider", "claude-code", "--model", model, "--thinking", "low", "--session-dir", path.join(work, "sessions"), ...extraArgs, prompt],
			{ cwd: path.join(work, "project"), env: { ...process.env, PI_CLAUDE_CODE_UPSTREAM_URL: `http://127.0.0.1:${port}`, ...env }, stdio: ["ignore", "pipe", "pipe"] });
		let output = "";
		pi.stdout.on("data", (d) => (output += d));
		pi.stderr.on("data", (d) => (output += d));
		const timer = setTimeout(() => pi.kill("SIGTERM"), 180_000);
		pi.on("close", (code) => { clearTimeout(timer); resolve({ code, output: output.trim().slice(-300) }); });
	});

const isTurn = (r) => !!r.body?.stream && Array.isArray(r.body?.messages);
const first = await run("Reply with one word: OK.", [], {});
const firstTurns = requests.filter(isTurn);
const second = await run("Again, one word.", ["--continue"], { PI_ADVISOR: "off" });
const secondTurns = requests.filter(isTurn).slice(firstTurns.length);
server.close();
if (process.env.ADVISOR_REPLAY_DUMP) fs.writeFileSync(process.env.ADVISOR_REPLAY_DUMP, JSON.stringify(requests));
fs.rmSync(work, { recursive: true, force: true });

const advisorIn = (turns) => turns.some((r) => JSON.stringify(r.body.messages).includes('"name":"advisor"'));
console.log(JSON.stringify({ pkg, model, first: { exit: first.code, turns: firstTurns.length, advisorAdded: advisorIn(firstTurns) }, second: { exit: second.code, turns: secondTurns.length, unknown: secondTurns.flatMap((r) => r.unknown), advisorPrompt: secondTurns.some((r) => JSON.stringify(r.body).includes("# Advisor Tool")), answer: second.output } }));

const failures = [];
if (first.code !== 0 || !firstTurns.length) failures.push(`the first run failed (exit ${first.code}, ${firstTurns.length} turns): ${first.output}`);
// Without the advisor in the first turn's messages the check proves nothing.
if (!advisorIn(firstTurns)) failures.push("the first turn didn't add the advisor tool, so nothing is tested");
if (!secondTurns.length) failures.push("the second run sent no turn");
for (const r of secondTurns) for (const u of r.unknown) failures.push(`the second turn names a tool it doesn't declare (${u})`);
if (secondTurns.some((r) => JSON.stringify(r.body).includes("# Advisor Tool"))) failures.push("the second turn still carries the advisor prompt");
if (second.code !== 0) failures.push(`the second run failed (exit ${second.code}): ${second.output}`);
for (const f of failures) console.error("advisor-replay: " + f);
process.exit(failures.length ? 1 : 0);
