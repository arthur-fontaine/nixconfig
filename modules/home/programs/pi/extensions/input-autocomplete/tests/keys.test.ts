import assert from "node:assert/strict";
import { test } from "node:test";
import { cycle } from "../keys.ts";

test("cycle: Down wraps around, and needs a second suggestion", () => {
	assert.equal(cycle("next", 5, 0), 1);
	assert.equal(cycle("next", 5, 4), 0);
	assert.equal(cycle("next", 1, 0), undefined);
	assert.equal(cycle("next", 0, 0), undefined);
});

test("cycle: Up goes back, and leaves the first one to the history", () => {
	assert.equal(cycle("previous", 5, 3), 2);
	assert.equal(cycle("previous", 5, 0), undefined);
	assert.equal(cycle(undefined, 5, 2), undefined);
});
