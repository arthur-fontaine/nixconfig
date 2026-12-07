#!/usr/bin/env node
// One Pi turn on the claude-code provider, against a loopback stand-in for api.anthropic.com
// that records the request Claude Code builds and answers it itself: nothing reaches the API,
// no tokens are spent. Then checks what the request carried:
//
//   [PI_ADVISOR=off] node advisor-request.mjs [--pkg <pi-claude-code>] [--model claude-sonnet-5]
//       [--expect-no-advisor-tool] [--expect-no-advisor-prompt]
//       [--expect-advisor-tool] [--expect-advisor-prompt]
//
// The project's settings ask for advisorModel = "fable", as default.nix does, so the advisor
// is off only when the session's override (PI_ADVISOR here) turns it off. --pkg defaults to
// the package built from ../pi-claude-code.nix.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const expect = new Set(args.filter((a) => a.startsWith("--expect-")));

const repo = path.resolve(here, "../../../../..");
const pkg =
	opt("--pkg") ??
	execFileSync("nix", ["build", "--no-link", "--print-out-paths", "--impure", "--expr",
		`let pkgs = (builtins.getFlake "path:${repo}").inputs.nixpkgs.legacyPackages.\${builtins.currentSystem}; in import ${path.join(here, "../pi-claude-code.nix")} { inherit pkgs; }`], { encoding: "utf8" }).trim();
const model = opt("--model", "claude-sonnet-5");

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

const requests = [];
const server = http.createServer(async (req, res) => {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	let body = null;
	try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
	requests.push({ url: req.url, body });
	if (req.method === "POST" && /^\/v1\/messages(\?|$)/.test(req.url) && body?.stream) {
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

const work = fs.mkdtempSync(path.join(os.tmpdir(), "advisor-request-"));
fs.mkdirSync(path.join(work, "project/.pi"), { recursive: true });
fs.writeFileSync(path.join(work, "project/.pi/settings.json"), JSON.stringify({ advisorModel: "fable" }));
const pi = spawn("pi", ["-p", "--approve", "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-tools",
	"-e", path.join(pkg, "src/index.ts"), "--provider", "claude-code", "--model", model, "--thinking", "low", "--session-dir", path.join(work, "sessions"), "Reply with one word: OK."],
	{ cwd: path.join(work, "project"), env: { ...process.env, PI_CLAUDE_CODE_UPSTREAM_URL: `http://127.0.0.1:${port}` }, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
pi.stdout.on("data", (d) => (output += d));
pi.stderr.on("data", (d) => (output += d));
const timer = setTimeout(() => pi.kill("SIGTERM"), 180_000);
const code = await new Promise((r) => pi.on("close", r));
clearTimeout(timer);
server.close();
fs.rmSync(work, { recursive: true, force: true });

// The session's turns: the requests that carry Pi's tools (Claude Code's side queries don't).
const turns = requests.filter((r) => Array.isArray(r.body?.tools) && r.body.tools.some((t) => /^mcp__/.test(t.name ?? "")) || (r.body?.messages && r.body?.stream));
const advisorTool = turns.some((r) => (r.body.tools ?? []).some((t) => /^advisor_\d+$/.test(String(t.type))));
// Claude Code puts Anthropic's executor prompt in a <system-reminder> of the first user message.
const advisorPrompt = turns.some((r) => JSON.stringify(r.body).includes("# Advisor Tool"));
if (process.env.ADVISOR_REQUEST_DUMP) fs.writeFileSync(process.env.ADVISOR_REQUEST_DUMP, JSON.stringify(requests));
console.log(JSON.stringify({ PI_ADVISOR: process.env.PI_ADVISOR ?? null, pkg, model, piExit: code, requests: requests.length, turns: turns.length, advisorTool, advisorPrompt, answer: output.trim().slice(-200) }));

const failures = [];
if (code !== 0) failures.push(`pi exited ${code}`);
if (!turns.length) failures.push("no turn request was recorded");
if (expect.has("--expect-no-advisor-tool") && advisorTool) failures.push("the request carries the advisor tool");
if (expect.has("--expect-no-advisor-prompt") && advisorPrompt) failures.push("the request carries the advisor prompt");
if (expect.has("--expect-advisor-tool") && !advisorTool) failures.push("the request has no advisor tool");
if (expect.has("--expect-advisor-prompt") && !advisorPrompt) failures.push("the request has no advisor prompt");
for (const f of failures) console.error("advisor-request: " + f);
process.exit(failures.length ? 1 : 0);
