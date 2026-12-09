import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fromSessions, latestIn } from "../diagnostics.ts";

const windows = (five: number, seven = 0.5) => ({
	unifiedWindows: { five_hour: { utilization: five, resetsAt: 1796775000, status: "allowed" }, seven_day: { utilization: seven, resetsAt: 1797073200 } },
	overageStatus: "rejected",
	isUsingOverage: false,
});

// A session line as Pi writes it: the assistant message carries its diagnostics.
const line = (at: number, five: number, extra: unknown[] = []) =>
	JSON.stringify({
		type: "message",
		timestamp: new Date(at).toISOString(),
		message: {
			role: "assistant",
			diagnostics: [
				{ type: "claude-code.native-assistant.v1", timestamp: at, details: { carrier: { big: "x".repeat(2000) } } },
				{ type: "claude-code.rate-limit", timestamp: at, details: windows(five) },
				...extra,
			],
		},
	});

test("the last rate-limit diagnostic of the lines wins", () => {
	const found = latestIn([line(1000, 0.1), line(2000, 0.2), JSON.stringify({ type: "message", message: { role: "user" } })]);
	assert.equal(found?.at, 2000);
	assert.equal(found?.fiveHour?.utilization, 0.2);
	assert.equal(found?.sevenDay?.utilization, 0.5);
	assert.equal(found?.overageStatus, "rejected");
	assert.equal(found?.usingOverage, false);
});

test("lines without the diagnostic, cut lines and junk are skipped", () => {
	const cut = line(3000, 0.9).slice(40);
	assert.equal(latestIn([cut, "", "not json", "{\"claude-code.rate-limit\":1}", line(1000, 0.1)])?.at, 1000);
	assert.equal(latestIn([cut]), undefined);
	assert.equal(latestIn([JSON.stringify({ message: { role: "assistant", diagnostics: [{ type: "claude-code.rate-limit", details: {} }] } })]), undefined);
});

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "herdr-diag-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function session(project: string, name: string, lines: string[], ageMs: number, now: number) {
	const file = path.join(dir, "sessions", project, name);
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, `${lines.join("\n")}\n`);
	utimesSync(file, (now - ageMs) / 1000, (now - ageMs) / 1000);
}

test("the latest diagnostic among recently modified sessions", () => {
	const now = 10_000_000;
	session("a", "1.jsonl", [line(now - 5000, 0.3)], 5000, now);
	session("b", "2.jsonl", [line(now - 2000, 0.4)], 2000, now);
	session("c", "old.jsonl", [line(now - 1000, 0.99)], 60 * 60_000, now);
	assert.equal(fromSessions(dir, now)?.fiveHour?.utilization, 0.4);
});

test("only the most recently modified files are read, and only their tail", () => {
	const now = 10_000_000;
	for (let i = 0; i < 6; i++) session("p", `${i}.jsonl`, [line(now - i * 1000, i / 10)], i * 1000, now);
	// The oldest of the six has the newest diagnostic, but is past the limit of files.
	session("p", "6.jsonl", [line(now + 1, 0.77)], 6000, now);
	assert.equal(fromSessions(dir, now, { files: 5 })?.fiveHour?.utilization, 0);
	// A diagnostic buried before the tail isn't found; the tail's own lines are.
	rmSync(path.join(dir, "sessions", "p"), { recursive: true });
	session("q", "big.jsonl", [line(now - 100, 0.55), ...Array.from({ length: 50 }, () => line(now - 50, 0.1).replace("claude-code.rate-limit", "other"))], 1, now);
	assert.equal(fromSessions(dir, now, { files: 1, tail: 4000 })?.fiveHour?.utilization, undefined);
});

test("no sessions folder, no diagnostic", () => {
	assert.equal(fromSessions(path.join(dir, "nope"), 1), undefined);
});
