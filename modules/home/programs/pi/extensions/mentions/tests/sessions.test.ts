import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { recentSessions, sessionName } from "../../_shared/sessions.ts";

const header = (cwd: string) => JSON.stringify({ type: "session", cwd });
const info = (name: string) => JSON.stringify({ type: "session_info", name });

test("sessionName is the last session_info name", () => {
	assert.equal(sessionName([header("/x"), info("first"), '{"type":"message"}', info("second")].join("\n")), "second");
	assert.equal(sessionName(header("/x")), undefined);
	assert.equal(sessionName([info("a"), info("  ")].join("\n")), undefined);
});

test("recentSessions lists recent named sessions, not the current one or old ones", () => {
	const root = mkdtempSync(path.join(os.tmpdir(), "mentions-sessions-"));
	try {
		const dir = path.join(root, "--proj--");
		mkdirSync(dir);
		const write = (n: string, lines: string[], ageMs = 0) => {
			const file = path.join(dir, n);
			writeFileSync(file, lines.join("\n"));
			const at = new Date(Date.now() - ageMs);
			utimesSync(file, at, at);
			return file;
		};
		write("a.jsonl", [header("/api"), info("api-worker")]);
		write("unnamed.jsonl", [header("/x")]);
		write("old.jsonl", [header("/old"), info("old-one")], 3 * 24 * 3600 * 1000);
		const me = write("me.jsonl", [header("/me"), info("mine")]);
		assert.deepEqual(recentSessions(root, Date.now(), me), [{ name: "api-worker", cwd: "/api" }]);
		assert.deepEqual(recentSessions(path.join(root, "missing"), Date.now()), []);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
