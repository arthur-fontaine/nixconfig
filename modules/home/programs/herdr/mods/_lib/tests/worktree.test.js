import assert from "node:assert/strict";
import { test } from "node:test";
import { wtClick, wtOrchestrator, wtArgv, isProjectSpace } from "../worktree.js";
import { orchestratorName } from "../../../kanban/src/herdr.ts";
import { CONV_ORCHESTRATOR_RE } from "../../../conventions/pi-sessions.js";

test("worktree: a click on an open worktree only selects its space (its last tab shows)", () =>
  assert.deepEqual(wtClick({ space: { id: "s1" } }), [["space.select", { id: "s1" }]]));
test("worktree: a click on a checkout without a space opens one with a plain shell", () =>
  assert.deepEqual(wtClick({ space: null, path: "/r/wt-a", machine: null }), [["space.new", { folder: "/r/wt-a", machine: "" }]]));
test("worktree: Orchestrator focuses the one there", () =>
  assert.deepEqual(wtOrchestrator({ space: { id: "s1", tabs: [{ id: "t1", named: true, name: "wt-a-orchestrator" }] }, label: "wt-a", folder: "/r/wt-a", home: "/h" }),
    [["space.select", { id: "s1" }], ["tab.select", { id: "t1" }]]));
test("worktree: Orchestrator starts one when there is none", () =>
  assert.deepEqual(wtOrchestrator({ space: { id: "s1", tabs: [] }, label: "wt a", folder: "/r/wt-a", home: "/h" }),
    [["space.select", { id: "s1" }], ["tab.new", { space: "s1", name: "wt-a-orchestrator", folder: "/r/wt-a", argv: wtArgv("wt-a", "/h") }]]));
test("worktree: without a space, Orchestrator opens one with it", () =>
  assert.deepEqual(wtOrchestrator({ space: null, label: "wt-a", folder: "/r/wt-a", home: "/h", machine: null }),
    [["space.new", { folder: "/r/wt-a", machine: "", tab: "wt-a-orchestrator", argv: wtArgv("wt-a", "/h") }]]));
// The kanban names the project orchestrator's tab; the mods must find it.
test("worktree: the kanban's orchestrator tab name is one the mods recognise", () =>
  assert.equal(CONV_ORCHESTRATOR_RE.test(orchestratorName("ddd ts/mono")), true));
test("worktree: Orchestrator finds the one there under any worktree name, never the project's", () => {
  const space = { id: "s1", tabs: [{ id: "tp", named: true, name: "repo-project-orchestrator" }, { id: "t2", named: true, name: "old-name-orchestrator" }] };
  assert.deepEqual(wtOrchestrator({ space, label: "wt-a", folder: "/r/wt-a", home: "/h" }), [["space.select", { id: "s1" }], ["tab.select", { id: "t2" }]]);
});
test("worktree: an unnamed tab is never taken for an orchestrator", () =>
  assert.equal(wtOrchestrator({ space: { id: "s1", tabs: [{ id: "t1", named: false, name: "wt-a-orchestrator" }] }, label: "wt-a", folder: "/r/wt-a", home: "/h" })[1][0], "tab.new"));
test("worktree: the orchestrator's argv names it and gives its role prompt", () =>
  assert.deepEqual(wtArgv("wt a", "/h"), ["pi", "--name", "wt-a-orchestrator", "--role", "worktree-orchestrator"]));
test("worktree: in a project's space, Orchestrator focuses the project's one (never a second Pi there)", () => {
  const space = { id: "sp", tabs: [{ id: "t1", named: false, name: "1" }, { id: "tp", named: true, name: "repo-project-orchestrator" }] };
  assert.deepEqual(wtOrchestrator({ space, label: "repo", folder: "/r", home: "/h" }), [["space.select", { id: "sp" }], ["tab.select", { id: "tp" }]]);
});
// nix-new keeps these spaces (the kanban's, one per repo) out of its list of open worktrees.
test("worktree: a project's space is the one with a project orchestrator tab", () => {
  assert.equal(isProjectSpace({ tabs: [{ named: true, name: "1" }, { named: true, name: "repo-project-orchestrator" }] }), true);
  assert.equal(isProjectSpace({ tabs: [{ named: true, name: "wt-a-orchestrator" }, { named: false, name: "repo-project-orchestrator" }] }), false);
  assert.equal(isProjectSpace({}), false);
});
