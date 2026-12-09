import assert from "node:assert/strict";
import test from "node:test";
import { CONV_ORCHESTRATOR_RE, CONV_SESSION_AWK, convParseTitle, convSessionDirName, convSessionHidden } from "../pi-sessions.js";

// What the + popover leaves out of its resume list (and so what a close can't call resumable).
test("old orchestrators are hidden sessions, chats aren't", () => {
  for (const n of ["Orchestrator", "main-orchestrator", "nixconfig-project-orchestrator"]) assert.equal(convSessionHidden(n), true, n);
  for (const n of ["k31 islands", "", null, "fix #12", "orchestrator notes", "general-purpose#534df88b"]) assert.equal(convSessionHidden(n), false, String(n));
});

test("the rule matches the old orchestrators' tab names, not a chat that mentions one", () => {
  for (const name of ["Orchestrator", "wt-a-orchestrator", "monorepo-project-orchestrator"]) assert.equal(CONV_ORCHESTRATOR_RE.test(name), true, name);
  for (const name of ["Pi", "orchestrator-notes", "shell-1"]) assert.equal(CONV_ORCHESTRATOR_RE.test(name), false, name);
});

test("Pi's session folder for a path, with or without a final slash", () => {
  assert.equal(convSessionDirName("/Users/a/code/github.com/x/main"), "--Users-a-code-github.com-x-main--");
  assert.equal(convSessionDirName("/Users/a/x/"), "--Users-a-x--");
  assert.equal(convSessionDirName("/Users/a/x.y"), "--Users-a-x.y--");
});

test("a Pi terminal's title gives its session name and folder", () => {
  assert.deepEqual(convParseTitle("π - herdr-layout-ideas - main"), { name: "herdr-layout-ideas", folder: "main" });
  assert.deepEqual(convParseTitle("π - a - b - main"), { name: "a - b", folder: "main" });
  assert.deepEqual(convParseTitle("π - main"), { name: null, folder: "main" });
  assert.equal(convParseTitle("zsh"), null);
  assert.equal(convParseTitle(undefined), null);
});

test("the awk program is one program text", () => assert.match(CONV_SESSION_AWK, /^function out\(\)/));
