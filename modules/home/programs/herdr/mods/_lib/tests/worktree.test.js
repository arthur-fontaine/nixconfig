import assert from "node:assert/strict";
import { test } from "node:test";
import { wtClick, isProjectSpace } from "../worktree.js";

test("worktree: a click on an open worktree only selects its space (its last tab shows)", () =>
  assert.deepEqual(wtClick({ space: { id: "s1" } }), [["space.select", { id: "s1" }]]));
test("worktree: a click on a checkout without a space opens one with a plain shell", () =>
  assert.deepEqual(wtClick({ space: null, path: "/r/wt-a", machine: null }), [["space.new", { folder: "/r/wt-a", machine: "" }]]));
// my-launcher keeps these old spaces (one per repo, made by the kanban) out of its list of open worktrees.
test("worktree: an old project's space is the one with a project orchestrator tab", () => {
  assert.equal(isProjectSpace({ tabs: [{ named: true, name: "1" }, { named: true, name: "repo-project-orchestrator" }] }), true);
  assert.equal(isProjectSpace({ tabs: [{ named: true, name: "wt-a-orchestrator" }, { named: false, name: "repo-project-orchestrator" }] }), false);
  assert.equal(isProjectSpace({}), false);
});
