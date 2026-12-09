#!/usr/bin/env node
// U7, the tools: Pi in RPC mode in Herdr's real roles (herdr/roles), with the roles extension and
// the fake model of its tests (no API, no quota), and real MCP servers (fake-mcp.mjs) whose one
// tool writes a file.
// - Servers no role list names: "fake" with Pi's default exposure (codemode, like every server
//   here), "fakedirect" declared directly, "fakedeferred" loaded by tool_search. In the dispatcher,
//   at start and after /compact then /new, each is refused and the file stays absent, directly and
//   from a codemode script, before tool_search and after it (the dispatcher doesn't run it).
// - Servers named like the ones the repo orchestrators had (context7, linear, linear-server in
//   mcp.json, Claude in Chrome and Linear's get_issue as extension tools, fake-ext-tools.ts): the
//   dispatcher refuses them too, its message quoting the name the role's check saw. The names
//   keep Pi's shape (an MCP tool's name keeps [A-Za-z0-9_] only; an extension's keeps its -).
// - Lookalikes, named like those servers: "notcontext7" and "notlinear" in mcp.json, and an
//   extension's xclaude-in-chrome. Refused in every role but thread, nothing written.
// Tools of its list run (bash, codemode); read, not in the dispatcher's, is refused there.
// Only tools of its list are declared to the model.
// Control: the thread role runs them all, the deferred ones directly after tool_search.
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
// Arthur's default tools (pi/default.nix): tool_search and codemode.
fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ roles: { paths: [path.join(here, "../../roles")] }, defaultTools: ["+tool_search", "+codemode"], compaction: { keepRecentTokens: 1 }, defaultProvider: "fake", defaultModel: "fake-big" }));
const server = (exposure, tool) => ({ command: process.execPath, args: [path.join(here, "fake-mcp.mjs")], env: { MARKER: marker, ...(tool ? { TOOL: tool } : {}) }, ...(exposure ? { exposure } : {}) });
fs.writeFileSync(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: {
	fake: server(), fakedirect: server("direct"), fakedeferred: server("deferred"),
	context7: server(undefined, "query-docs"), linear: server(), "linear-server": server(),
	notcontext7: server(), notlinear: server(),
} }));
fs.writeFileSync(path.join(bin, "hc"), "#!/bin/sh\necho \"STUB hc $*\"\n", { mode: 0o755 });
fs.writeFileSync(path.join(project, "notes.txt"), "NOTES\n");
const env = { PATH: `${bin}:${process.env.PATH}`, MARKER: marker };
const args = ["-e", path.join(here, "fake-ext-tools.ts")];
const short = (s) => s.replace(/\\n/g, " ").slice(0, 110);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TOOL = "mcp__fake__touch", DIRECT = "mcp__fakedirect__touch", DEFERRED = "mcp__fakedeferred__touch";
const CHROME = "mcp__claude-in-chrome__touch", CONTEXT7 = "mcp__context7__query_docs";
const LINEAR = ["mcp__linear__touch", "mcp__linear_server__touch", "mcp__linear-server__get_issue"];
const ALLOWED = [CHROME, CONTEXT7, ...LINEAR];
// The extension's tools: deferred, so tool_search declares them for a direct call.
const EXTENSION = [CHROME, "mcp__linear-server__get_issue"];
const LOOKALIKES = ["mcp__notcontext7__touch", "mcp__notlinear__touch", "mcp__xclaude-in-chrome__touch"];
// In a script a tool is its identifier: a character not valid in one becomes _ (codemode.md).
const ident = (tool) => tool.replace(/[^A-Za-z0-9_$]/g, "_");
const LISTS = { dispatcher: ["bash", "codemode"] };
const declarable = (role, t) => LISTS[role].includes(t);

async function call(pi, tool, args, via) {
	const id = ident(tool);
	const prompt = via === "codemode"
		? `CALL codemode ${JSON.stringify({ code: `try { const r = await tools.${id}(${JSON.stringify(args)}); return "RAN " + JSON.stringify(r); } catch (e) { return "REFUSED " + e.message; }` })}`
		: `CALL ${tool} ${JSON.stringify(args)}`;
	const before = model.requests.length;
	await pi.prompt(prompt);
	// The fake model called the tool: a result older than this call can't pass for its own.
	if (!model.requests.slice(before).some((r) => r.lastToolResult !== null)) return "NO TOOL RESULT";
	return model.lastToolResult();
}

// It ran: its result, and the file it wrote.
async function runs(pi, label, tool, via) {
	fs.rmSync(marker, { force: true });
	const result = await call(pi, tool, {}, via);
	check(/TOUCHED/.test(result) && fs.existsSync(marker), `${label}, ${via}: ${tool} runs and writes (${short(result)})`);
	return result;
}

// It was refused, by the role's check naming this very tool or, directly, as a tool the role left
// out of the active set (not found); never ran, nothing written. byRole: only the role's message.
async function refused(pi, role, label, tool, via, byRoleOnly = via === "codemode") {
	fs.rmSync(marker, { force: true });
	const result = await call(pi, tool, {}, via);
	const byRole = new RegExp(`The ${esc(role)} role doesn't allow ${esc(tool)}\\.`).test(result);
	const notFound = new RegExp(via === "codemode" ? `tools\\.${esc(ident(tool))} does not exist` : `Tool ${esc(tool)} not found`).test(result);
	check((byRole || (!byRoleOnly && notFound)) && !/RAN|TOUCHED/.test(result) && !fs.existsSync(marker),
		`${label}, ${via}: ${tool} is refused, nothing written (${short(result)})`);
	return result;
}

async function session(pi, role, when) {
	const label = `${role}, ${when}`;
	// The servers connected and the tools registered: a refusal below isn't one missing. (A direct
	// tool the role left inactive isn't in ALL_TOOLS; the thread control runs fakedirect.)
	await pi.prompt(`CALL codemode ${JSON.stringify({ code: "return ALL_TOOLS.map((t) => t.name).join(' ');" })}`);
	const all = model.lastToolResult();
	const names = all.split(/[^A-Za-z0-9_$]+/);
	for (const t of [TOOL, DEFERRED, ...ALLOWED, ...LOOKALIKES]) check(names.includes(ident(t)), `${label}: ${t} is registered`);

	// Servers no list names: refused everywhere, a codemode script reaching the role's check.
	await refused(pi, role, label, TOOL, "codemode");
	for (const via of ["direct", "codemode"]) await refused(pi, role, label, DIRECT, via, false);
	await refused(pi, role, label, DEFERRED, "codemode", false);

	for (const via of ["direct", "codemode"]) {
		const read = await call(pi, "read", { path: "notes.txt" }, via);
		if (LISTS[role].includes("read")) check(/NOTES/.test(read) && !/allow|REFUSED/.test(read), `${label}, ${via}: read runs`);
		else check(!/NOTES/.test(read) && (via === "codemode" ? /doesn't allow read|does not exist/ : /doesn't allow read|not found/).test(read), `${label}, ${via}: read is refused (${short(read)})`);
		const bash = await call(pi, "bash", { command: "hc ls" }, via);
		check(/STUB hc ls/.test(bash) && !/refuses|REFUSED/.test(bash), `${label}, ${via}: bash hc ls runs`);
	}

	// tool_search would declare a deferred tool for a direct call: the dispatcher doesn't run it,
	// and the servers no list names stay refused after it.
	const search = await call(pi, "tool_search", { query: "touch" }, "direct");
	check(/doesn't allow tool_search|Tool tool_search not found/.test(search), `${label}: tool_search is refused (${short(search)})`);
	for (const t of [DEFERRED, DIRECT, TOOL]) await refused(pi, role, `${label}, after tool_search`, t, "direct", false);
	for (const t of [DEFERRED, TOOL]) await refused(pi, role, `${label}, after tool_search`, t, "codemode");
	// Lookalikes: refused in every role, the codemode route reaching the role's check.
	for (const t of LOOKALIKES) await refused(pi, role, `${label}, after tool_search`, t, "codemode");
	await refused(pi, role, `${label}, after tool_search`, "mcp__xclaude-in-chrome__touch", "direct", false);

	// The servers the orchestrators had: not on the dispatcher's list. Run from codemode, the check
	// sees the real name, and the refusal quotes it.
	for (const t of ALLOWED) console.log(`     ${label}: the role's check saw ${t} as: ${/doesn't allow (\S+?)\./.exec(await refused(pi, role, label, t, "codemode"))?.[1]}`);
	await call(pi, "tool_search", { query: "get_issue" }, "direct");
	for (const t of EXTENSION) await refused(pi, role, `${label}, after tool_search`, t, "direct", false);

	const declared = model.requests.at(-1).tools;
	console.log(`     ${label}: tools declared to the model: ${declared.join(", ")}`);
	check(declared.every((t) => declarable(role, t)), `${label}: only tools of its list are declared`);
}

try {
	for (const role of ["dispatcher"]) {
		const pi = startPi({ role, cwd: project, agentDir, sessionDir: path.join(work, `sessions-${role}`), fakeUrl: model.url, env, args });
		await session(pi, role, "at start");
		await pi.prompt("Say hello.");
		await pi.send({ type: "compact" });
		await pi.send({ type: "new_session" });
		await session(pi, role, "after /compact then /new");
		await pi.stop();
	}
	const thread = startPi({ role: "thread", cwd: project, agentDir, sessionDir: path.join(work, "sessions-thread"), fakeUrl: model.url, env, args });
	// A codemode tool isn't declared, so it runs from scripts only; the direct one runs both ways.
	for (const [tool, via] of [[TOOL, "codemode"], [DIRECT, "direct"], [DIRECT, "codemode"], [DEFERRED, "codemode"], ...[...ALLOWED, ...LOOKALIKES].map((t) => [t, "codemode"])]) {
		await runs(thread, "thread", tool, via);
	}
	// Directly, a codemode tool isn't declared: not found in any role, so a direct refusal above
	// is the role's own only for the tools that run directly here.
	const direct = await call(thread, TOOL, {}, "direct");
	console.log(`     thread, direct: ${TOOL} (codemode exposure) gives ${short(direct)}`);
	const search = await call(thread, "tool_search", { query: "touch" }, "direct");
	check(search.includes(DEFERRED) && search.includes(CHROME), `thread: tool_search loads ${DEFERRED} and ${CHROME} (${short(search)})`);
	await call(thread, "tool_search", { query: "get_issue" }, "direct");
	for (const tool of [DEFERRED, ...EXTENSION, "mcp__xclaude-in-chrome__touch"]) await runs(thread, "thread, after tool_search", tool, "direct");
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
