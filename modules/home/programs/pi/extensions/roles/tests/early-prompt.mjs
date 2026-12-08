#!/usr/bin/env node
// A prompt that arrives before the roles extension's session_start handler has run (an
// extension ahead of it is slow to start, and hc types a worker's brief at once) still runs in
// the role: its first request goes to the role's model with its instruction and only its tools,
// and the provider hears of the advisor before it. Pi in RPC mode against the fake model (rpc.mjs).
//
//   node early-prompt.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeModel, startPi } from "./rpc.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const failures = [];
const check = (ok, what) => {
	console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
	if (!ok) failures.push(what);
};

const model = await startFakeModel();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "roles-early-"));
const agentDir = path.join(work, "agent"), rolesDir = path.join(work, "roles"), project = path.join(work, "project");
for (const d of [agentDir, rolesDir, project]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ roles: { paths: [rolesDir] }, defaultTools: ["+codemode"], codemode: { mode: "only" }, defaultProvider: "fake", defaultModel: "fake-big" }));
const INSTRUCTION = "EARLY-PROBE-INSTRUCTION";
fs.writeFileSync(path.join(rolesDir, "probe.md"), `---\nmodel: fake/fake-small\neffort: low\ntools: [read, tool_search]\nadvisor: off\n---\n${INSTRUCTION}\n`);
const eventsFile = path.join(work, "events.jsonl");
const advisorNotes = () => (fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l).advisor) : []);

try {
	const pi = startPi({ role: "probe", cwd: project, agentDir, sessionDir: path.join(work, "sessions"), fakeUrl: model.url,
		before: [path.join(here, "slow-start.ts")], env: { FAKE_EVENTS: eventsFile, SLOW_START_MS: "3000", EARLY_MESSAGE: "Say hello." } });
	const settled = pi.waitFor((rec) => rec.type === "agent_settled", 60_000, "the early message's run");
	let advisorAtFirstRequest;
	const firstRequest = new Promise((resolve) => {
		const timer = setInterval(() => {
			if (!model.requests.length) return;
			clearInterval(timer);
			advisorAtFirstRequest = advisorNotes();
			resolve();
		}, 5);
	});
	await firstRequest;
	await settled;
	const r = model.requests[0];
	check(r?.model === "fake-small", `the first request goes to the role's model (${r?.model})`);
	check(!!r && r.system.includes(INSTRUCTION), "the first request carries the role's instruction");
	const declared = r?.tools ?? [];
	// Without the role, the session's settings declare codemode, which the role excludes.
	check(!!r && declared.every((t) => ["read", "tool_search"].includes(t)), `the first request declares only the role's tools (${declared.join(", ") || "none"})`);
	check(advisorAtFirstRequest?.at(-1) === "off", `the provider heard the advisor is off before the first request (${advisorAtFirstRequest?.join(", ") || "nothing"})`);
	const state = await pi.send({ type: "get_state" });
	check(state.model?.id === "fake-small", `the session stays on the role's model (${state.model?.id})`);
	await pi.stop();
	const file = fs.readdirSync(path.join(work, "sessions")).find((f) => f.endsWith(".jsonl"));
	const entries = file ? fs.readFileSync(path.join(work, "sessions", file), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
	const roleAt = entries.findIndex((e) => e.type === "custom" && e.customType === "role");
	const userAt = entries.findIndex((e) => e.message?.role === "user");
	check(roleAt >= 0 && roleAt < userAt, `the role is noted before the first user message (role ${roleAt}, user ${userAt})`);
} catch (e) {
	failures.push(String(e?.message ?? e));
	console.log("FAIL " + (e?.message ?? e));
} finally {
	model.close();
	fs.rmSync(work, { recursive: true, force: true });
}
console.log(failures.length ? `${failures.length} failed` : "all held");
process.exit(failures.length ? 1 : 0);
