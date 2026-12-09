import { test } from "node:test";
import assert from "node:assert/strict";
import { setting } from "../src/env.ts";

test("HERDR_THREADS_* wins, HERDR_KANBAN_* is the fallback", () => {
  assert.equal(setting({ HERDR_THREADS_PORT: "1", HERDR_KANBAN_PORT: "2" }, "PORT"), "1");
  assert.equal(setting({ HERDR_KANBAN_PORT: "2" }, "PORT"), "2");
  assert.equal(setting({}, "PORT"), undefined);
});
