import test from "node:test";
import assert from "node:assert/strict";
import { INFO_RECENT, infoRecent } from "../model.js";

test("Recent calls are the latest 3, running ones first (A16)", () => {
  const calls = (p, n) => Array.from({ length: n }, (_, i) => ({ id: p + i }));
  assert.equal(INFO_RECENT, 3);
  assert.deepEqual(infoRecent(calls("r", 1), calls("h", 5)).map((c) => c.id), ["r0", "h0", "h1"]);
  assert.deepEqual(infoRecent([], calls("h", 2)).map((c) => c.id), ["h0", "h1"]);
  assert.deepEqual(infoRecent(calls("r", 4), calls("h", 2)).map((c) => c.id), ["r0", "r1", "r2"]);
  assert.deepEqual(infoRecent(), []);
});

test("Recent calls keep a script's steps on it, not as rows of their own (A16)", () => {
  const script = { id: "s", kind: "code", nested: [{ id: "s/1" }, { id: "s/2" }] };
  const out = infoRecent([], [script, { id: "a" }, { id: "b" }, { id: "c" }]);
  assert.deepEqual(out.map((c) => c.id), ["s", "a", "b"]);
  assert.equal(out[0].nested.length, 2);
});
