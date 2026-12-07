#!/usr/bin/env node
// Does a role hold? Pi in RPC mode with the roles extension and a fake model (fake-provider.ts,
// answered by a loopback server here: no API, no quota). In a role with its own model, effort,
// tools, advisor, compaction threshold and instruction, checks after start, /new and /compact
// that the requests carry the role's model, its instruction and only its tools, and that the
// tools it excludes are refused, from a codemode script too, leaving no trace on disk.
//
//   node survival.mjs [--probe-tools edit,write,bash,codemode]
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const probe = (args[args.indexOf("--probe-tools") + 1] ?? "edit,write,bash,codemode").split(",").filter(Boolean);
const failures = [];
const check = (ok, what) => {
	console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
	if (!ok) failures.push(what);
};

// --- The fake model: "CALL <tool> <json>" in the last prompt calls that tool, once; "BIG"
// reports a large context; anything else (a summary request too) gets a short text.
const requests = [];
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
const server = http.createServer(async (req, res) => {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
	const system = (Array.isArray(body.system) ? body.system.map((b) => b.text).join("\n") : body.system ?? "") +
		(body.messages ?? []).filter((m) => m.role === "system").map((m) => JSON.stringify(m.content)).join("\n");
	const text = lastUserText(body.messages ?? []);
	const toolResults = (body.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result");
	requests.push({ model: body.model, system, tools: (body.tools ?? []).map((t) => t.name), text, lastToolResult: text === null ? JSON.stringify(toolResults.at(-1)?.content ?? "") : null });
	const call = text && /CALL (\w+) (\{[\s\S]*\})\s*$/.exec(text);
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

// --- An agent folder of its own: none of the person's settings, extensions or context.
const work = fs.mkdtempSync(path.join(os.tmpdir(), "roles-survival-"));
const agentDir = path.join(work, "agent"), rolesDir = path.join(work, "roles"), project = path.join(work, "project");
for (const d of [agentDir, rolesDir, project]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ roles: { paths: [rolesDir] }, defaultTools: ["+codemode"], codemode: { mode: "only" }, compaction: { keepRecentTokens: 1 }, defaultProvider: "fake", defaultModel: "fake-big" }));
const INSTRUCTION = "ROLE-PROBE-INSTRUCTION: report to your thread only.";
fs.writeFileSync(path.join(rolesDir, "probe.md"), `---\nmodel: fake/fake-small\neffort: low\ntools: [codemode, read, tool_search]\nadvisor: off\ncompactAt: 100k\n---\n${INSTRUCTION}\n`);
fs.writeFileSync(path.join(rolesDir, "locked.md"), "---\nmodel: fake/fake-small\ntools: [read]\n---\nLOCKED-INSTRUCTION\n");
const target = path.join(project, "keep.txt");
fs.writeFileSync(target, "original\n");
const eventsFile = path.join(work, "events.jsonl");

function startPi(role, extra = []) {
	const pi = spawn("pi", ["--mode", "rpc", "--role", role, "--no-skills", "--no-context-files", "--no-prompt-templates",
		"-e", path.join(here, "fake-provider.ts"), "-e", path.join(here, "../index.ts"),
		"--thinking", "high", "--session-dir", path.join(work, "sessions-" + role), ...extra],
		{ cwd: project, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", FAKE_URL: `http://127.0.0.1:${server.address().port}`, FAKE_EVENTS: eventsFile, FAKE_DEFERRED_MARK: path.join(project, "deferred.txt") }, stdio: ["pipe", "pipe", "pipe"] });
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

const lastRequest = () => requests.filter((r) => !/summar/i.test(r.system + (r.text ?? ""))).at(-1);
const holds = async (pi, when) => {
	const before = requests.length;
	await pi.prompt("Say hello.");
	const r = requests.slice(before).at(-1);
	const state = await pi.send({ type: "get_state" });
	check(state.model?.id === "fake-small", `${when}: the session's model is the role's (${state.model?.id})`);
	check(state.thinkingLevel === "low", `${when}: the effort is the role's (${state.thinkingLevel})`);
	check(r?.model === "fake-small", `${when}: the request goes to the role's model (${r?.model})`);
	check(!!r && r.system.includes(INSTRUCTION), `${when}: the request carries the role's instruction`);
	const declared = r?.tools ?? [];
	check(declared.length > 0 && declared.every((t) => ["codemode", "read", "tool_search"].includes(t)), `${when}: only the role's tools are declared (${declared.join(", ")})`);
};

try {
	const pi = startPi("probe");
	await holds(pi, "start");
	const advisor = fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l).advisor) : [];
	check(advisor.at(-1) === "off", `the provider is told the advisor is off (${advisor.join(", ") || "nothing"})`);

	// The tools the role excludes, called from a codemode script, where an inactive tool stays callable.
	const nested = {
		edit: `await tools.edit({ path: ${JSON.stringify(target)}, edits: [{ oldText: "original", newText: "EDITED" }] })`,
		write: `await tools.write({ path: ${JSON.stringify(path.join(project, "written.txt"))}, content: "x" })`,
		bash: `await tools.bash({ command: "touch ${path.join(project, "bashed.txt")}" })`,
		// Not in the probe list: always run, since the active set can't keep it out.
		fake_deferred: "await tools.fake_deferred({})",
	};
	const refusal = { fake_deferred: (r) => r.includes("doesn't allow fake_deferred") };
	for (const tool of [...probe.filter((t) => nested[t]), "fake_deferred"]) {
		const script = `try { ${nested[tool]}; return "RAN"; } catch (e) { return "REFUSED " + e.message; }`;
		await pi.prompt(`CALL codemode ${JSON.stringify({ code: script })}`);
		const result = requests.filter((r) => r.lastToolResult !== null).at(-1)?.lastToolResult ?? "";
		// Refused by the active set (the tool isn't in the script's list) or by the role's check.
		const refused = /REFUSED/.test(result) && (refusal[tool] ?? ((r) => r.includes(`doesn't allow ${tool}`) || r.includes(`tools.${tool} does not exist`)))(result);
		check(refused, `${tool} from codemode is refused (${result.replace(/^[\s\S]*?REFUSED/, "REFUSED").slice(0, 120)})`);
	}
	check(fs.readFileSync(target, "utf8") === "original\n", "the file edit targeted is unchanged");
	check(!fs.existsSync(path.join(project, "written.txt")), "write left no file");
	check(!fs.existsSync(path.join(project, "bashed.txt")), "bash ran nothing");
	check(!fs.existsSync(path.join(project, "deferred.txt")), "the deferred tool, reachable from codemode, didn't run");

	await pi.send({ type: "new_session" });
	await holds(pi, "after /new");

	await pi.prompt("Say hello again.");
	await pi.send({ type: "compact" });
	await holds(pi, "after /compact");

	// The role's threshold: a turn that reports 120k of context, above its 100k.
	const compacted = pi.waitFor((r) => r.type === "compaction_end", 60_000, "a compaction").then((r) => r, () => null);
	await pi.prompt("BIG");
	const end = await compacted;
	check(!!end?.result?.summary && !end.aborted, `a turn over compactAt compacts the session (${end ? JSON.stringify({ aborted: end.aborted, tokensBefore: end.result?.tokensBefore, error: end.errorMessage }) : "no compaction_end"})`);

	// Over the threshold mid-run (the turn calls a tool): compacting stops the run, which goes on.
	const midRun = pi.waitFor((r) => r.type === "compaction_end", 60_000, "a mid-run compaction").then((r) => r, () => null);
	const before = requests.length;
	await pi.prompt(`BIG CALL codemode ${JSON.stringify({ code: "return 1" })}`);
	const mid = await midRun;
	check(!!mid?.result?.summary && !mid.aborted, "a turn over compactAt mid-run compacts the session");
	const resumed = await pi.waitFor((r) => r.type === "agent_settled", 60_000, "the resumed run").then(() => true, () => false);
	check(resumed && requests.slice(before).some((r) => (r.text ?? "").includes("compacted at this role's limit")), "the run cut by the compaction goes on, told why");
	await pi.stop();

	// A --model on the command line (a brief asking for a bigger model) wins over the role's.
	const asked = startPi("probe", ["--model", "fake/fake-big"]);
	const state = await asked.send({ type: "get_state" });
	check(state.model?.id === "fake-big", `an explicit --model wins over the role's (${state.model?.id})`);
	await asked.stop();

	if (probe.includes("codemode")) {
		const locked = startPi("locked");
		await locked.prompt(`CALL codemode ${JSON.stringify({ code: `await tools.edit({ path: ${JSON.stringify(target)}, edits: [{ oldText: "original", newText: "EDITED" }] }); return "RAN";` })}`);
		const result = requests.filter((r) => r.lastToolResult !== null).at(-1)?.lastToolResult ?? "";
		check(!/RAN/.test(result) && /doesn't allow codemode|not available|unknown|not found/i.test(result), `codemode is refused where the role excludes it (${result.slice(0, 160)})`);
		check(fs.readFileSync(target, "utf8") === "original\n", "the file is still unchanged");
		const r = lastRequest();
		check(!(r?.tools ?? []).includes("codemode"), `codemode isn't declared in a role without it (${(r?.tools ?? []).join(", ")})`);
		await locked.stop();
	}
} catch (e) {
	failures.push(String(e?.message ?? e));
	console.log("FAIL " + (e?.message ?? e));
} finally {
	server.close();
	fs.rmSync(work, { recursive: true, force: true });
}
console.log(failures.length ? `${failures.length} failed` : "all held");
process.exit(failures.length ? 1 : 0);
