import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { recordFailure } from "../failures.ts";

test("failures are appended as JSON lines and rotated past the size cap", () => {
	const dir = mkdtempSync(path.join(tmpdir(), "auto-mode-failures-"));
	try {
		const file = path.join(dir, "auto-mode", "failures.jsonl");
		recordFailure(file, { verdict: { kind: "too_long", error: "prompt is too long" } }, 200);
		const first = JSON.parse(readFileSync(file, "utf8").trim());
		assert.equal(first.verdict.error, "prompt is too long");
		assert.match(first.at, /^\d{4}-\d\d-\d\dT/);
		recordFailure(file, { pad: "x".repeat(300) }, 200);
		recordFailure(file, { verdict: { kind: "unavailable" } }, 200);
		assert.ok(existsSync(`${file}.1`));
		assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
