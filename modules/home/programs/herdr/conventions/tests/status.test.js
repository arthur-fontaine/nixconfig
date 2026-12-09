import assert from "node:assert/strict";
import test from "node:test";
import { CONV_RANK, convBusy, convNeedsYou, convUrgent } from "../status.js";

test("status: blocked > done > working > idle", () =>
  assert.deepEqual(Object.keys(CONV_RANK).sort((a, b) => CONV_RANK[b] - CONV_RANK[a]), ["blocked", "done", "working", "idle"]));
test("status: needs you is blocked or done; urgent only blocked; busy only working", () => {
  for (const s of ["blocked", "done", "working", "idle", null, undefined, "error"]) {
    assert.equal(convNeedsYou(s), s === "blocked" || s === "done", String(s));
    assert.equal(convUrgent(s), s === "blocked", String(s));
    assert.equal(convBusy(s), s === "working", String(s));
  }
});
