#!/usr/bin/env node
// Does a role hold? Pi in RPC mode with the roles extension and a fake model (rpc.mjs: no API,
// no quota). In a role with its own model, effort, tools, advisor, compaction threshold and
// instruction, checks after start, /new and /compact that the requests carry the role's model,
// its instruction and only its tools, and that the tools it excludes are refused, from a
// codemode script too, leaving no trace on disk.
//
//   node survival.mjs [--probe-tools edit,write,bash,codemode]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFakeModel, startPi as startPiIn } from "./rpc.mjs";

const args = process.argv.slice(2);
const probe = (args[args.indexOf("--probe-tools") + 1] ?? "edit,write,bash,codemode").split(",").filter(Boolean);
const failures = [];
const check = (ok, what) => {
	console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
	if (!ok) failures.push(what);
};

const model = await startFakeModel();
const requests = model.requests;

// --- An agent folder of its own: none of the person's settings, extensions or context.
const work = fs.mkdtempSync(path.join(os.tmpdir(), "roles-survival-"));
const agentDir = path.join(work, "agent"), rolesDir = path.join(work, "roles"), project = path.join(work, "project");
for (const d of [agentDir, rolesDir, project]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ roles: { paths: [rolesDir] }, defaultTools: ["+codemode"], codemode: { mode: "only" }, compaction: { keepRecentTokens: 1 }, defaultProvider: "fake", defaultModel: "fake-big" }));
const INSTRUCTION = "ROLE-PROBE-INSTRUCTION: report to your thread only.";
fs.writeFileSync(path.join(rolesDir, "probe.md"), `---\nmodel: fake/fake-small\neffort: low\ntools: [codemode, read, tool_search]\nadvisor: off\ncompactAt: 100k\n---\n${INSTRUCTION}\n`);
fs.writeFileSync(path.join(rolesDir, "locked.md"), "---\nmodel: fake/fake-small\ntools: [read]\n---\nLOCKED-INSTRUCTION\n");
// Bash limited to a list, and the same role without one.
fs.writeFileSync(path.join(rolesDir, "looker.md"), "---\nmodel: fake/fake-small\ntools: [!edit, !write]\nbash:\n  - git [-C *] status **\n  - \"!git ** --output* **\"\n---\nLOOKER\n");
fs.writeFileSync(path.join(rolesDir, "free.md"), "---\nmodel: fake/fake-small\ntools: [!edit, !write]\n---\nFREE\n");
const target = path.join(project, "keep.txt");
fs.writeFileSync(target, "original\n");
const eventsFile = path.join(work, "events.jsonl");

const startPi = (role, extra = []) => startPiIn({ role, cwd: project, agentDir, sessionDir: path.join(work, "sessions-" + role), fakeUrl: model.url,
	env: { FAKE_EVENTS: eventsFile, FAKE_DEFERRED_MARK: path.join(project, "deferred.txt") }, args: extra });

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

	// bash with a list: from a codemode script, what writes is refused and git status runs, after
	// /compact then /new too; without a list, everything runs.
	execFileSync("git", ["init", "-q"], { cwd: project });
	const bashFrom = async (pi, command) => {
		await pi.prompt(`CALL codemode ${JSON.stringify({ code: `try { const r = await tools.bash({ command: ${JSON.stringify(command)} }); return "RAN " + JSON.stringify(r.output ?? r); } catch (e) { return "REFUSED " + e.message; }` })}`);
		return model.lastToolResult();
	};
	const writes = { "echo x > bash-written.txt": "bash-written.txt", "sed -i '' s/original/SED/ keep.txt": null, "git commit --allow-empty -m x": null };
	const looksOnly = async (pi, when) => {
		for (const command of Object.keys(writes)) {
			const result = await bashFrom(pi, command);
			check(/REFUSED[^"]*looker role refuses this command/.test(result), `${when}: bash ${command} is refused (${result.replace(/^[\s\S]*?REFUSED/, "REFUSED").slice(0, 110)})`);
		}
		const ok = await bashFrom(pi, "git status --short --branch");
		check(/RAN[\s\S]*##/.test(ok), `${when}: bash git status runs (${ok.slice(0, 80)})`);
	};
	const looker = startPi("looker");
	await looksOnly(looker, "bash list at start");
	await looker.send({ type: "compact" });
	await looker.send({ type: "new_session" });
	await looksOnly(looker, "bash list after /compact then /new");
	await looker.stop();
	check(fs.readFileSync(target, "utf8") === "original\n" && !fs.existsSync(path.join(project, "bash-written.txt")), "the refused commands left no trace");
	check(execFileSync("git", ["rev-list", "--all", "--count"], { cwd: project, encoding: "utf8" }).trim() === "0", "no commit was made");
	const free = startPi("free");
	const ran = await bashFrom(free, "echo x > bash-written.txt");
	check(/RAN/.test(ran) && fs.existsSync(path.join(project, "bash-written.txt")), `without a bash list, any command runs (${ran.slice(0, 80)})`);
	await free.stop();
} catch (e) {
	failures.push(String(e?.message ?? e));
	console.log("FAIL " + (e?.message ?? e));
} finally {
	model.close();
	fs.rmSync(work, { recursive: true, force: true });
}
console.log(failures.length ? `${failures.length} failed` : "all held");
process.exit(failures.length ? 1 : 0);
