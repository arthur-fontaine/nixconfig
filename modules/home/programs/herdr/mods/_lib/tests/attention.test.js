import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionList, attentionNext, attentionWants } from "../attention.js";

const a = (address, status, seq, focused = false) => ({ address, status, seq, focused });

test("attention: blocked first, then done, each most recent first; working and idle left out", () =>
  assert.deepEqual(attentionList([a("w", "working", 9), a("d1", "done", 5), a("b1", "blocked", 1), a("d2", "done", 7), a("i", "idle", 8), a("b2", "blocked", 3)]).map((x) => x.address),
    ["b2", "b1", "d2", "d1"]));
test("attention: jump goes to the first one not focused", () =>
  assert.equal(attentionNext([a("b", "blocked", 3, true), a("d", "done", 1)]).address, "d"));
test("attention: jump stays on the focused one when it is the only one", () =>
  assert.equal(attentionNext([a("b", "blocked", 3, true)]).address, "b"));
test("attention: nothing to jump to", () => assert.equal(attentionNext([a("w", "working", 1)]), null));
test("attention: a status without seq still sorts", () =>
  assert.deepEqual(attentionList([{ address: "x", status: "done" }, a("y", "blocked")]).map((x) => x.address), ["y", "x"]));
test("attention: which statuses want the person", () => {
  for (const s of ["blocked", "done"]) assert.equal(attentionWants(s), true);
  for (const s of ["working", "idle", null, undefined]) assert.equal(attentionWants(s), false);
});
