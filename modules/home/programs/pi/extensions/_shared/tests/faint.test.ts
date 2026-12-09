import assert from "node:assert/strict";
import { test } from "node:test";
import { fadeOf, faint } from "../faint.ts";

test("faint mixes colours toward the background and fadeOf reads the theme's text colour", () => {
	const fade = { text: { r: 200, g: 200, b: 200 }, background: { r: 0, g: 0, b: 0 }, amount: 0.5 };
	assert.equal(faint("ls", fade), "\x1b[38;2;100;100;100mls\x1b[39m");
	assert.equal(fadeOf({ getFgAnsi: () => "" }, 0.5), undefined);
	assert.deepEqual(fadeOf({ getFgAnsi: () => "\x1b[38;2;200;200;200m", appearance: "dark" }, 0.5)?.text, { r: 200, g: 200, b: 200 });
});
