import assert from "node:assert/strict";
import { test } from "node:test";
import { escapes, stripAnsi, stripSgr } from "../ansi.ts";

test("stripSgr drops colours and styles only; stripAnsi drops every escape", () => {
	const line = "\x1b[1;38;2;1;2;3mA\x1b[0m\x1b]8;;https://x\x07B\x1b]8;;\x07";
	assert.equal(stripSgr(line), "A\x1b]8;;https://x\x07B\x1b]8;;\x07");
	assert.equal(stripAnsi(line), "AB");
	assert.equal(escapes("\x1b[31mx\x1b[39m").length, 2);
});
