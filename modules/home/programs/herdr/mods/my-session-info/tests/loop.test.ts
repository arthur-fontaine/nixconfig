// The panel's loop and its watchdogs (inventory: the Info panel froze on one session for days).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { infoLoopError, infoLoopStuck } from "../model.js";

test("a loop is stuck once it hasn't beaten for the stall, unless a bounded call may still answer", () => {
  assert.equal(infoLoopStuck({ beatAt: 1000, now: 3999, stall: 3000 }), false);
  assert.equal(infoLoopStuck({ beatAt: 1000, now: 4001, stall: 3000 }), true);
  // Waiting on an exec bounded until 12 000: not stuck before, stuck after.
  assert.equal(infoLoopStuck({ beatAt: 1000, pendingUntil: 12000, now: 11000, stall: 3000 }), false);
  assert.equal(infoLoopStuck({ beatAt: 1000, pendingUntil: 12000, now: 12001, stall: 3000 }), true);
  // A loop that never started isn't the watchdog's to restart.
  assert.equal(infoLoopStuck({ beatAt: null, now: 99999, stall: 3000 }), false);
});

test("a failed turn is recorded with its stage, time and the top of its stack", () => {
  const e = infoLoopError(new Error("boom"), "after exec:chunk", Date.parse("2026-11-27T13:24:09.000Z"));
  assert.equal(e.message, "boom");
  assert.equal(e.stage, "after exec:chunk");
  assert.equal(e.iso, "2026-11-27T13:24:09.000Z");
  assert.ok(e.stack.split("\n").length <= 6);
  assert.deepEqual(infoLoopError("the loop stopped beating 3.8s ago", "awaiting poll", 0), { at: 0, iso: "1970-01-01T00:00:00.000Z", stage: "awaiting poll", message: "the loop stopped beating 3.8s ago", stack: null });
});

// Herdr runtime behaviour, not reproducible in Node: a continuation that runs past ~0.5 s is
// interrupted, no catch or .catch() sees it, and every promise behind it stays pending. Only a
// watchdog outside the loop recovers: these keep its pieces in place.
const src = await readFile(new URL("../main.js", import.meta.url), "utf8");
const body = (name) => {
  const at = src.search(new RegExp(`\\n  (async )?${name}\\(`));
  return src.slice(at, src.indexOf("\n  }\n", at));
};

test("init starts the loop and two watchdogs on two primitives (a timer and a sleeping task)", () => {
  assert.match(body("init"), /this\.start\(cx\);\s*this\.watchdog\(cx\);\s*this\.sleeper\(cx\);/);
  assert.match(body("watchdog"), /cx\.timer\.every\(/);
  assert.match(body("sleeper"), /cx\.sleep\(/);
});

test("every await of a turn beats: it goes through wait() or a bounded call, never a bare promise", () => {
  const awaits = body("turn").split("\n").filter((l) => /\bawait\b/.test(l));
  assert.ok(awaits.length > 0);
  for (const l of awaits) assert.match(l, /await this\.(wait|bounded|fileOf|read|readUsage|loadGit|injectFault)\(/, l.trim());
});

test("a replaced loop ends at its next await: wait() checks the generation", () => {
  assert.match(body("wait"), /gen !== this\.gen\) throw OLD/);
});
