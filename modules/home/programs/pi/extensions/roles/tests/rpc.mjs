// Pi in RPC mode against a fake model, for tests that drive a session: the model is a loopback
// server speaking Anthropic's Messages API (fake-provider.ts points the "fake" provider at it),
// so no API and no quota. survival.mjs uses it, and so may a caller's test of its own roles.
//
// The fake model: "CALL <tool> <json>" at the end of the last prompt calls that tool, once;
// "BIG" reports a large context; anything else (a summary request too) gets a short text.
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const FAKE_PROVIDER = path.join(here, "fake-provider.ts");
export const ROLES_EXTENSION = path.join(here, "../index.ts");

const sse = (events) => events.map((d) => `event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`).join("");
const lastUserText = (messages) => {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role !== "user") continue;
		const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
		if (blocks.some((b) => b.type === "tool_result")) return null;
		return blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
	}
	return "";
};

/** The fake model's server: { url, requests, lastToolResult(), close() }. */
export async function startFakeModel() {
	const requests = [];
	const server = http.createServer(async (req, res) => {
		const chunks = [];
		for await (const c of req) chunks.push(c);
		const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
		const system = (Array.isArray(body.system) ? body.system.map((b) => b.text).join("\n") : body.system ?? "") +
			(body.messages ?? []).filter((m) => m.role === "system").map((m) => JSON.stringify(m.content)).join("\n");
		const text = lastUserText(body.messages ?? []);
		const toolResults = (body.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result");
		requests.push({ model: body.model, system, tools: (body.tools ?? []).map((t) => t.name), text, lastToolResult: text === null ? JSON.stringify(toolResults.at(-1)?.content ?? "") : null });
		// Tool names may hold a - (mcp__claude-in-chrome__navigate, mcp__context7__query-docs).
		const call = text && /CALL ([\w-]+) (\{[\s\S]*\})\s*$/.exec(text);
		const big = text && /\bBIG\b/.test(text);
		const usage = { input_tokens: big ? 120_000 : 1_000, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
		const start = { type: "message_start", message: { id: "msg_fake", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } };
		const events = call
			? [start,
				{ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${requests.length}`, name: call[1], input: {} } },
				{ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: call[2] } },
				{ type: "content_block_stop", index: 0 },
				{ type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } },
				{ type: "message_stop" }]
			: [start,
				{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
				{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "done" } },
				{ type: "content_block_stop", index: 0 },
				{ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
				{ type: "message_stop" }];
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(sse(events));
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	return {
		url: `http://127.0.0.1:${server.address().port}`,
		requests,
		/** The content of the last tool result the model was sent, as JSON text. */
		lastToolResult: () => requests.filter((r) => r.lastToolResult !== null).at(-1)?.lastToolResult ?? "",
		close: () => server.close(),
	};
}

/**
 * Pi in RPC mode in a role, with the fake provider and the roles extension. agentDir holds its
 * settings (roles.paths among them); env is added to the process's; before: extensions loaded
 * ahead of the roles extension, whose session_start handlers run first.
 * -> { send(cmd), prompt(text), waitFor(pred), records, stop(), stderr() }
 */
export function startPi({ role, cwd, agentDir, sessionDir, fakeUrl, env = {}, args = [], before = [] }) {
	const pi = spawn("pi", ["--mode", "rpc", ...(role ? ["--role", role] : []), "--no-skills", "--no-context-files", "--no-prompt-templates",
		"-e", FAKE_PROVIDER, ...before.flatMap((e) => ["-e", e]), "-e", ROLES_EXTENSION, "--thinking", "high", "--session-dir", sessionDir, ...args],
		{ cwd, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", FAKE_URL: fakeUrl, ...env }, stdio: ["pipe", "pipe", "pipe"] });
	let buffer = "", stderr = "", id = 0;
	const listeners = new Set();
	const records = [];
	pi.stdout.on("data", (d) => {
		buffer += d;
		let i;
		while ((i = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, i).replace(/\r$/, "");
			buffer = buffer.slice(i + 1);
			if (!line) continue;
			let rec;
			try { rec = JSON.parse(line); } catch { continue; }
			records.push(rec);
			for (const l of listeners) l(rec);
		}
	});
	pi.stderr.on("data", (d) => (stderr += d));
	const waitFor = (pred, ms = 60_000, what = "an event") =>
		new Promise((resolve, reject) => {
			const timer = setTimeout(() => { listeners.delete(l); reject(new Error(`timed out waiting for ${what}; stderr: ${stderr.slice(-800)}`)); }, ms);
			const l = (rec) => { if (pred(rec)) { clearTimeout(timer); listeners.delete(l); resolve(rec); } };
			listeners.add(l);
		});
	const send = async (cmd) => {
		const rid = `r${++id}`;
		const reply = waitFor((r) => r.type === "response" && r.id === rid, 60_000, cmd.type);
		pi.stdin.write(JSON.stringify({ ...cmd, id: rid }) + "\n");
		const r = await reply;
		if (!r.success) throw new Error(`${cmd.type}: ${r.error}`);
		return r.data;
	};
	const prompt = async (message) => {
		const settled = waitFor((r) => r.type === "agent_settled", 120_000, "agent_settled");
		const data = await send({ type: "prompt", message });
		if (data?.disposition !== "handled") await settled;
	};
	const stop = () => new Promise((r) => { pi.on("close", r); pi.stdin.end(); setTimeout(() => pi.kill("SIGTERM"), 10_000).unref(); });
	return { send, prompt, waitFor, records, stop, stderr: () => stderr };
}
