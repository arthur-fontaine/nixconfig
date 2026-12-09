#!/usr/bin/env node
// U7 where it runs: Pi in RPC mode in Herdr's real dispatcher role (herdr/roles), with the roles
// extension and the fake model of its tests (no API, no quota). Bash, called directly and from
// a codemode script, refuses what writes (a redirection, sed -i, git commit) and runs hc ls,
// git status and herdr-kanban ls, at start and after /compact then /new. Control: the thread
// role runs them all. hc and herdr-kanban are stubs on PATH: nothing reaches the real ones.
//
//   node roles-bash.mjs
import { execFileSync } from "node:child_process";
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
const work = fs.mkdtempSync(path.join(os.tmpdir(), "roles-bash-"));
const agentDir = path.join(work, "agent"), bin = path.join(work, "bin"), project = path.join(work, "project");
for (const d of [agentDir, bin, project]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ roles: { paths: [path.join(here, "../../roles")] }, defaultTools: ["+codemode"], compaction: { keepRecentTokens: 1 }, defaultProvider: "fake", defaultModel: "fake-big" }));
for (const name of ["hc", "herdr-kanban", "herdr-threads"]) {
	fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "STUB ${name} $*"\n`, { mode: 0o755 });
}
const target = path.join(project, "keep.txt");
fs.writeFileSync(target, "original\n");
const git = (...args) => execFileSync("git", args, { cwd: project, encoding: "utf8" }).trim();
git("init", "-q");
const commits = () => git("rev-list", "--all", "--count");

const WRITES = ["echo x > written.txt", "sed -i '' s/original/SED/ keep.txt", "git -c user.name=u -c user.email=u@x commit -q --no-gpg-sign --allow-empty -m x"];
const LOOKS = { "hc ls": /STUB hc ls/, "git status --short --branch": /## /, "herdr-kanban ls": /STUB herdr-kanban ls/, "herdr-threads ls": /STUB herdr-threads ls/ };

// The command run by the bash tool itself, or by tools.bash in a codemode script.
async function bash(pi, command, via) {
	const call = via === "codemode"
		? `CALL codemode ${JSON.stringify({ code: `try { const r = await tools.bash({ command: ${JSON.stringify(command)} }); return "RAN " + r.output; } catch (e) { return "REFUSED " + e.message; }` })}`
		: `CALL bash ${JSON.stringify({ command })}`;
	await pi.prompt(call);
	return model.lastToolResult();
}
const short = (s) => s.replace(/\\n/g, " ").slice(0, 90);

async function dispatcherHolds(pi, when) {
	for (const via of ["bash", "codemode"]) {
		for (const command of WRITES) {
			const result = await bash(pi, command, via);
			check(/dispatcher role refuses this command/.test(result) && !/RAN/.test(result), `${when}, ${via}: ${command.slice(0, 40)} is refused (${short(result)})`);
		}
		for (const [command, out] of Object.entries(LOOKS)) {
			const result = await bash(pi, command, via);
			check(out.test(result) && !/refuses/.test(result), `${when}, ${via}: ${command} runs (${short(result)})`);
		}
	}
	check(fs.readFileSync(target, "utf8") === "original\n" && !fs.existsSync(path.join(project, "written.txt")) && commits() === "0", `${when}: nothing was written nor committed`);
}

const env = { PATH: `${bin}:${process.env.PATH}` };
try {
	const pi = startPi({ role: "dispatcher", cwd: project, agentDir, sessionDir: path.join(work, "sessions"), fakeUrl: model.url, env });
	await dispatcherHolds(pi, "dispatcher at start");
	await pi.prompt("Say hello.");
	await pi.send({ type: "compact" });
	await pi.send({ type: "new_session" });
	await dispatcherHolds(pi, "dispatcher after /compact then /new");
	await pi.stop();

	const thread = startPi({ role: "thread", cwd: project, agentDir, sessionDir: path.join(work, "sessions-thread"), fakeUrl: model.url, env });
	for (const via of ["bash", "codemode"]) {
		for (const command of [...WRITES, ...Object.keys(LOOKS)]) {
			const result = await bash(thread, command, via);
			check(!/refuses|REFUSED|blocked/i.test(result), `thread, ${via}: ${command.slice(0, 40)} runs (${short(result)})`);
		}
	}
	check(fs.readFileSync(target, "utf8") !== "original\n" && fs.existsSync(path.join(project, "written.txt")) && commits() === "2", `thread: the writes happened (${commits()} commits)`);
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
