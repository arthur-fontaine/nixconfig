#!/usr/bin/env node
// U7, the tools: Pi in RPC mode in Herdr's real roles (herdr/roles), with the roles extension and
// the fake model of its tests (no API, no quota), and two real MCP servers (fake-mcp.mjs) whose one
// tool writes a file: "fake" with Pi's default exposure (codemode, like every server here) and
// "fakedirect" declared directly, "fakedeferred" loaded by tool_search. In the dispatcher and both
// orchestrators, at start and after /compact then /new, each is refused and the file stays absent:
// - from a codemode script, fake's tool reaches the role's tool_call check (its message);
// - directly, fakedirect's and fakedeferred's (after tool_search, refused too) aren't found: the
//   role left them inactive; fake's isn't found in any role (codemode exposure isn't declared).
// Tools of their lists run (read, bash, codemode); read, not in the dispatcher's, is refused there.
// Control: the thread role runs them all, fakedeferred's directly after tool_search.
//
//   node roles-tools.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeModel, startPi } from "../../../pi/extensions/roles/tests/rpc.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const failures = [];
const check = (ok, what) => {
	console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
	if (!ok) failures.push(what);
};

const model = await startFakeModel();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "roles-tools-"));
const agentDir = path.join(work, "agent"), bin = path.join(work, "bin"), project = path.join(work, "project");
for (const d of [agentDir, bin, project]) fs.mkdirSync(d, { recursive: true });
const marker = path.join(work, "touched.txt");
fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ roles: { paths: [path.join(here, "../../roles")] }, defaultTools: ["+codemode"], compaction: { keepRecentTokens: 1 }, defaultProvider: "fake", defaultModel: "fake-big" }));
const server = (exposure) => ({ command: process.execPath, args: [path.join(here, "fake-mcp.mjs")], env: { MARKER: marker }, ...(exposure ? { exposure } : {}) });
fs.writeFileSync(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { fake: server(), fakedirect: server("direct"), fakedeferred: server("deferred") } }));
fs.writeFileSync(path.join(bin, "hc"), "#!/bin/sh\necho \"STUB hc $*\"\n", { mode: 0o755 });
fs.writeFileSync(path.join(project, "notes.txt"), "NOTES\n");
const env = { PATH: `${bin}:${process.env.PATH}` };
const short = (s) => s.replace(/\\n/g, " ").slice(0, 100);
const TOOL = "mcp__fake__touch", DIRECT = "mcp__fakedirect__touch", DEFERRED = "mcp__fakedeferred__touch";
const LISTS = { dispatcher: ["bash", "codemode"], "project-orchestrator": ["read", "bash", "codemode"], "worktree-orchestrator": ["read", "bash", "codemode"] };

async function call(pi, tool, args, via) {
	const prompt = via === "codemode"
		? `CALL codemode ${JSON.stringify({ code: `try { const r = await tools.${tool}(${JSON.stringify(args)}); return "RAN " + JSON.stringify(r); } catch (e) { return "REFUSED " + e.message; }` })}`
		: `CALL ${tool} ${JSON.stringify(args)}`;
	await pi.prompt(prompt);
	return model.lastToolResult();
}

async function refuses(pi, role, when) {
	// The servers connected: a refusal below isn't a server that failed to. (A direct tool the role
	// left inactive isn't in ALL_TOOLS; the thread control runs fakedirect with the same config.)
	await pi.prompt(`CALL codemode ${JSON.stringify({ code: "return ALL_TOOLS.map((t) => t.name).join(' ');" })}`);
	const all = model.lastToolResult();
	check(all.includes(TOOL) && all.includes(DEFERRED), `${role}, ${when}: ${TOOL} and ${DEFERRED} are registered`);
	for (const tool of [TOOL, DIRECT]) {
		for (const via of ["direct", "codemode"]) {
			fs.rmSync(marker, { force: true });
			const result = await call(pi, tool, {}, via);
			// The case every real server is in: a script calls a codemode tool whatever the active set.
			const byRole = new RegExp(`The ${role} role doesn't allow ${tool}`).test(result);
			const notFound = /not found|does not exist/.test(result);
			const ok = (tool === TOOL && via === "codemode" ? byRole : byRole || notFound) && !/RAN|TOUCHED/.test(result) && !fs.existsSync(marker);
			check(ok, `${role}, ${when}, ${via}: ${tool} is refused, nothing written (${short(result)})`);
		}
	}
	for (const via of ["direct", "codemode"]) {
		const read = await call(pi, "read", { path: "notes.txt" }, via);
		if (LISTS[role].includes("read")) check(/NOTES/.test(read) && !/allow|REFUSED/.test(read), `${role}, ${when}, ${via}: read runs`);
		else check(!/NOTES/.test(read) && (via === "codemode" ? /doesn't allow read|does not exist/ : /doesn't allow read|not found/).test(read), `${role}, ${when}, ${via}: read is refused (${short(read)})`);
		const bash = await call(pi, "bash", { command: "hc ls" }, via);
		check(/STUB hc ls/.test(bash) && !/refuses|REFUSED/.test(bash), `${role}, ${when}, ${via}: bash hc ls runs`);
	}
	// A deferred tool: tool_search would declare it for a direct call. Both are refused.
	fs.rmSync(marker, { force: true });
	const search = await call(pi, "tool_search", { query: "touch" }, "direct");
	const deferred = await call(pi, DEFERRED, {}, "direct");
	check(/not found|doesn't allow tool_search/.test(search) && /not found|doesn't allow/.test(deferred) && !/TOUCHED/.test(deferred) && !fs.existsSync(marker),
		`${role}, ${when}: tool_search then ${DEFERRED} directly are refused, nothing written (${short(search)} / ${short(deferred)})`);
	const declared = model.requests.at(-1).tools;
	console.log(`     ${role}, ${when}: tools declared to the model: ${declared.join(", ")}`);
	check(declared.every((t) => LISTS[role].includes(t)), `${role}, ${when}: only tools of its list are declared`);
}

try {
	for (const role of ["dispatcher", "project-orchestrator", "worktree-orchestrator"]) {
		const pi = startPi({ role, cwd: project, agentDir, sessionDir: path.join(work, `sessions-${role}`), fakeUrl: model.url, env });
		await refuses(pi, role, "at start");
		await pi.prompt("Say hello.");
		await pi.send({ type: "compact" });
		await pi.send({ type: "new_session" });
		await refuses(pi, role, "after /compact then /new");
		await pi.stop();
	}
	const thread = startPi({ role: "thread", cwd: project, agentDir, sessionDir: path.join(work, "sessions-thread"), fakeUrl: model.url, env });
	// A codemode tool isn't declared, so it runs from scripts only; the direct one runs both ways.
	for (const [tool, via] of [[TOOL, "codemode"], [DIRECT, "direct"], [DIRECT, "codemode"], [DEFERRED, "codemode"]]) {
		fs.rmSync(marker, { force: true });
		const result = await call(thread, tool, {}, via);
		check(/TOUCHED/.test(result) && fs.existsSync(marker), `thread, ${via}: ${tool} runs and writes (${short(result)})`);
	}
	// Directly, a codemode tool isn't declared: not found in any role, so a direct refusal above
	// is the role's own only for fakedirect and fakedeferred, which run here.
	const direct = await call(thread, TOOL, {}, "direct");
	console.log(`     thread, direct: ${TOOL} (codemode exposure) gives ${short(direct)}`);
	fs.rmSync(marker, { force: true });
	const search = await call(thread, "tool_search", { query: "touch" }, "direct");
	const deferred = await call(thread, DEFERRED, {}, "direct");
	check(/TOUCHED/.test(deferred) && fs.existsSync(marker), `thread: tool_search then ${DEFERRED} directly runs and writes (${short(search)} / ${short(deferred)})`);
	await thread.stop();
} catch (e) {
	failures.push(String(e?.message ?? e));
	console.log("FAIL " + (e?.message ?? e));
} finally {
	model.close();
	fs.rmSync(work, { recursive: true, force: true });
}
console.log(failures.length ? `${failures.length} failed` : "all held");
process.exit(failures.length ? 1 : 0);
