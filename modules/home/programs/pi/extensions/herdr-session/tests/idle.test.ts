import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { tick } from "../idle.ts";
import { type Deps, INTERVAL, poll } from "../poll.ts";

const BODY = { five_hour: { utilization: 42 }, seven_day: { utilization: 7 } };

let dir: string;
let sources: { pi: string; claude: string };
beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "herdr-idle-"));
	sources = { pi: path.join(dir, "sessions"), claude: path.join(dir, "projects") };
	mkdirSync(sources.pi);
	mkdirSync(sources.claude);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function deps(now: { t: number }, answer: () => Response) {
	const calls: number[] = [];
	const d: Deps = {
		dir,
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
	assert.equal(await tick(d, sources), "written");
	assert.equal(usage().at, now.t);
	now.t += INTERVAL; // the launchd agent's StartInterval
	assert.equal(await tick(d, sources), "written");
	assert.equal(usage().at, now.t);
	assert.equal(usage().fiveHour.utilization, 0.42);
});

test("a launchd tick every INTERVAL asks every time, though the last ask's fetch took a while", async () => {
	const now = { t: 1_000_000 };
	const calls: number[] = [];
	const d: Deps = {
		dir,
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
		assert.equal(await tick(d, sources), "written");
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
		if (s % 60 === 30) assert.equal(await tick(idle.d, sources), "skipped");
	}
	assert.equal(idle.calls.length, 0);
	assert.ok(pi.calls.length <= 600_000 / INTERVAL + 1);
});

test("the idle tick keeps the shared backoff after a 429", async () => {
	const now = { t: 1_000_000 };
	const { d, calls } = deps(now, () => new Response("no", { status: 429 }));
	assert.equal(await tick(d, sources), "failed");
	now.t += INTERVAL;
	assert.equal(await tick(d, sources), "skipped");
	assert.equal(calls.length, 1);
	assert.equal(JSON.parse(readFileSync(path.join(dir, "claude-usage.poll.json"), "utf8")).reason, "http-429");
});
