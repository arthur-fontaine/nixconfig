import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { tick } from "../idle.ts";
import { type Deps, INTERVAL, poll } from "../poll.ts";

const BODY = { five_hour: { utilization: 42 }, seven_day: { utilization: 7 } };

let dir: string;
let agentDir: string;
beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "herdr-idle-"));
	agentDir = mkdtempSync(path.join(tmpdir(), "pi-agent-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
	rmSync(agentDir, { recursive: true, force: true });
});

function deps(now: { t: number }, answer: () => Response) {
	const calls: number[] = [];
	const d: Deps = {
		dir,
		agentDir,
		now: () => now.t,
		token: async () => "tok",
		fetch: (async () => {
			calls.push(now.t);
			return answer();
		}) as typeof fetch,
	};
	return { d, calls };
}

const usage = () => JSON.parse(readFileSync(path.join(dir, "claude-usage.json"), "utf8"));

test("with no Pi running, each idle tick moves the usage's 'at'", async () => {
	const now = { t: 1_000_000 };
	writeFileSync(path.join(dir, "claude-usage.json"), JSON.stringify({ at: now.t - 3_600_000, fiveHour: { utilization: 0.1 }, sevenDay: null }));
	const { d } = deps(now, () => Response.json(BODY));
	assert.equal(await tick(d), "written");
	assert.equal(usage().at, now.t);
	now.t += INTERVAL; // the launchd agent's StartInterval
	assert.equal(await tick(d), "written");
	assert.equal(usage().at, now.t);
	assert.equal(usage().fiveHour.utilization, 0.42);
});

test("a launchd tick every INTERVAL asks every time, though the last ask's fetch took a while", async () => {
	const now = { t: 1_000_000 };
	const calls: number[] = [];
	const d: Deps = {
		dir,
		agentDir,
		now: () => now.t,
		token: async () => "tok",
		fetch: (async () => {
			calls.push(now.t);
			now.t += 3000; // the keychain and the request take a few seconds
			return Response.json(BODY);
		}) as typeof fetch,
	};
	for (let i = 0; i < 4; i++) {
		now.t = 1_000_000 + i * INTERVAL;
		assert.equal(await tick(d), "written");
	}
	assert.equal(calls.length, 4);
});

test("while Pi polls or answers, the idle tick doesn't ask", async () => {
	const now = { t: 1_000_000 };
	const pi = deps(now, () => Response.json(BODY));
	const idle = deps(now, () => Response.json(BODY));
	// Pi ticks every few seconds; the idle agent once a minute, at any phase.
	for (let s = 0; s < 600; s += 5) {
		now.t = 1_000_000 + s * 1000;
		await poll(pi.d);
		if (s % 60 === 30) assert.equal(await tick(idle.d), "skipped");
	}
	assert.equal(idle.calls.length, 0);
	assert.ok(pi.calls.length <= 600_000 / INTERVAL + 1);
});

test("the idle tick keeps the shared backoff after a 429", async () => {
	const now = { t: 1_000_000 };
	const { d, calls } = deps(now, () => new Response("no", { status: 429 }));
	assert.equal(await tick(d), "failed");
	now.t += INTERVAL;
	assert.equal(await tick(d), "skipped");
	assert.equal(calls.length, 1);
	assert.equal(JSON.parse(readFileSync(path.join(dir, "claude-usage.poll.json"), "utf8")).reason, "http-429");
});

// A session file as Pi writes it, the diagnostic stamped `at`.
function session(at: number, five: number) {
	const file = path.join(agentDir, "sessions", "proj", "s.jsonl");
	mkdirSync(path.dirname(file), { recursive: true });
	const diagnostics = [{ type: "claude-code.rate-limit", timestamp: at, details: { unifiedWindows: { five_hour: { utilization: five }, seven_day: { utilization: 0.5 } } } }];
	writeFileSync(file, `${JSON.stringify({ type: "message", message: { role: "assistant", diagnostics } })}\n`);
}

test("a turn's diagnostic newer than the usage is taken in, without asking the account", async () => {
	const now = { t: Date.now() };
	writeFileSync(path.join(dir, "claude-usage.json"), JSON.stringify({ at: now.t - 120_000, fiveHour: { utilization: 0.1 }, sevenDay: null }));
	session(now.t - 30_000, 0.3);
	const { d, calls } = deps(now, () => Response.json(BODY));
	assert.equal(await tick(d), "adopted");
	assert.equal(usage().at, now.t - 30_000);
	assert.equal(usage().fiveHour.utilization, 0.3);
	assert.equal(calls.length, 0);
});

test("a diagnostic older than the usage changes nothing", async () => {
	const now = { t: Date.now() };
	writeFileSync(path.join(dir, "claude-usage.json"), JSON.stringify({ at: now.t - 10_000, fiveHour: { utilization: 0.1 }, sevenDay: null }));
	session(now.t - 90_000, 0.9);
	const { d, calls } = deps(now, () => Response.json(BODY));
	assert.equal(await tick(d), "skipped");
	assert.equal(usage().fiveHour.utilization, 0.1);
	assert.equal(calls.length, 0);
});

test("ticking every minute with no session, the account is still asked about every 10 min", async () => {
	const now = { t: 1_000_000 };
	const { d, calls } = deps(now, () => Response.json(BODY));
	for (let m = 0; m < 60; m++) {
		now.t = 1_000_000 + m * 60_000;
		await tick(d);
	}
	assert.ok(calls.length >= 5 && calls.length <= 7, String(calls.length));
});
