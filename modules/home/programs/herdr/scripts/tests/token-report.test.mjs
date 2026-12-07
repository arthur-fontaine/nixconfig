import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { byThread, checkTargets, main, readSessions, targetsFrom } from "../token-report.mjs";

const now = Date.parse("2026-12-07T12:00:00Z");
const day = 864e5;
const iso = (t) => new Date(t).toISOString();

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

function root(sessions) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "token-report-"));
	made.push(dir);
	fs.mkdirSync(path.join(dir, "p"));
	const files = {};
	for (const [name, entries] of Object.entries(sessions)) {
		const file = path.join(dir, "p", name + ".jsonl");
		fs.writeFileSync(file, entries.map((e) => JSON.stringify(typeof e === "function" ? e(files) : e)).join("\n") + "\n");
		files[name] = file;
	}
	return { dir, files };
}
const turn = (t, usage, model = "claude-opus-5-5") => ({ type: "message", timestamp: iso(t), message: { role: "assistant", model, usage, content: [] } });
const user = (text) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });

test("the window applies to advisor calls and to turns; a turn's context is its totalTokens", () => {
	const { dir } = root({
		a: [
			{ type: "session", id: "a" },
			{ type: "session_info", name: "chat" },
			user("hi"),
			{ type: "custom", customType: "claude-code-advisor", timestamp: iso(now - 9 * day) },
			turn(now - 9 * day, { input: 1, totalTokens: 900_000 }),
			{ type: "custom", customType: "claude-code-advisor", timestamp: iso(now - day) },
			// An advisor turn: caches sum both requests, totalTokens is the last one.
			turn(now - day, { input: 10, cacheRead: 200_000, cacheWrite: 0, output: 10, totalTokens: 100_020 }),
		],
	});
	const [s] = readSessions(dir, now - 7 * day);
	assert.equal(s.reqs, 1);
	assert.equal(s.adv, 1);
	assert.equal(s.maxCtx, 100_020);
	assert.equal(s.kind, "main chat");
});

test("a worker goes under its thread: the noted parent session, else the terminal its brief reports to", () => {
	const { dir, files } = root({
		thread: [{ type: "session", id: "t" }, { type: "session_info", name: "my-thread" }, { type: "custom", customType: "hc-terminal", data: { terminal: "t1", parent: null, parentSession: null } }, user("do it"), turn(now - 3600e3, { input: 100_000 })],
		w1: [{ type: "session", id: "w1" }, (f) => ({ type: "custom", customType: "hc-terminal", data: { terminal: "t2", parent: "t1", parentSession: f.thread } }), user("brief"), turn(now - 3600e3, { input: 20_000, totalTokens: 20_000 })],
		w2: [{ type: "session", id: "w2" }, user("brief. Report with hc send t1 when done"), turn(now - 3600e3, { input: 30_000, totalTokens: 30_000 })],
		w3: [{ type: "session", id: "w3" }, user("Report with hc send t9"), turn(now - 3600e3, { input: 5_000 })],
	});
	const sessions = readSessions(dir, now - 7 * day);
	const threads = byThread(sessions);
	const mine = threads.find((t) => t.name === "my-thread");
	assert.equal(mine.workers.length, 2);
	assert.equal(mine.workersW, 50_000);
	assert.ok(threads.find((t) => t.name === "hc t9"));
	assert.ok(files.w1);
});

test("targets come from measuredBy's words, and --check fails beyond them", () => {
	const measuredBy = "Cibles : médiane « ctx first » des workers ≤ 25k ; « ctx max » d'un worker ≤ 400k (sa compaction) ; adv = 0 pour les workers ; part « hc worker » ≤ 25 % du total pondéré ; pour un thread avec workers, Σ workers ≤ 50 % du coût du thread lui-même.";
	const t = targetsFrom({ workerRule: { measuredBy } });
	assert.deepEqual([t.workerFirstCtxMedianMax, t.workerMaxCtxMax, t.workerAdvisorCalls, t.workerShareMax, t.threadWorkersShareMax], [25_000, 400_000, 0, 0.25, 0.5]);
	assert.throws(() => targetsFrom({ workerRule: { measuredBy: "rien" } }));

	const { dir } = root({
		thread: [{ type: "session", id: "t" }, { type: "session_info", name: "th" }, { type: "custom", customType: "hc-terminal", data: { terminal: "t1", parent: null } }, user("x"), turn(now - 1000, { input: 100_000 })],
		w: [{ type: "session", id: "w" }, user("Report with hc send t1"), { type: "custom", customType: "claude-code-advisor", timestamp: iso(now - 1000) }, turn(now - 1000, { input: 500_000, totalTokens: 500_000 })],
	});
	const failed = checkTargets(readSessions(dir, now - 7 * day), t).filter((r) => !r.ok).map((r) => r.name);
	assert.ok(failed.some((n) => n.startsWith("ctx max of worker")));
	assert.ok(failed.some((n) => n.startsWith("advisor calls of worker")));
	assert.ok(failed.includes("hc worker share of the total"));
	assert.ok(failed.some((n) => n.startsWith("Σ workers of th")));
	const targets = path.join(dir, "targets.json");
	fs.writeFileSync(targets, JSON.stringify(t));
	const run = main(["--root", dir, "--check", "--targets", targets, "--by-thread"], now);
	assert.equal(run.code, 1);
	assert.match(run.out, /By thread/);
	assert.equal(main(["--root", dir, "--kind", "orchestrator"], now).code, 0);
});

test("the registry's judge sessions (judge-<card>) count apart, never as the dispatcher, and --kind judge shows them", () => {
	const { dir } = root({
		j1: [{ type: "session", id: "j1" }, { type: "session_info", name: "judge-k3" }, { type: "custom", customType: "role", data: { name: "dispatcher" } }, user("You are the registry's judge."), turn(now - 3600e3, { input: 9_000, output: 30 }, "claude-sonnet-5-5")],
		d: [{ type: "session", id: "d" }, { type: "session_info", name: "dispatcher" }, user("hi"), turn(now - 3600e3, { input: 1_000 })],
	});
	const kinds = Object.fromEntries(readSessions(dir, now - 7 * day).map((s) => [s.name, s.kind]));
	assert.deepEqual(kinds, { "judge-k3": "judge", dispatcher: "main chat" });
	const { out, code } = main(["--days", "7", "--kind", "judge", "--root", dir], now);
	assert.equal(code, 0);
	assert.match(out, /; judge: /);
	assert.match(out, /^judge\s+judge-k3 /m);
	assert.doesNotMatch(out, /^main chat\s+dispatcher/m);
});
