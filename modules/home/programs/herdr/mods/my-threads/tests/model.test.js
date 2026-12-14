import assert from "node:assert/strict";
import { test } from "node:test";
import { THREAD_STATUSES, threadBuckets, threadDispatcherCommands, threadIsAgent, threadIsDispatcher, threadCardFolder, threadTopSessions, threadWorkers, threadIsCommand, threadWorkerStatus, threadMatches, threadSubLabel, threadBarWidths, threadFocus, threadIdle, threadIdleCommands, threadParseWorktrees, threadWorktreeOf, threadParseBranchDates, threadProposalDecision, threadProposalGestures, threadProposalCommand, threadCardGestures, threadCardCommand, threadCardOpens, threadIsQuick, threadQuickState, threadQuickGestures, threadQuickCommand } from "../model.js";

const s = (address, status, seq = 0) => ({ address, status, seq, title: address });
const card = (id, column, extra = {}) => ({ id, column, title: id, priority: 1, createdAt: 0, movedAt: 0, ...extra });

test("sidebar: the bar's statuses, in A15's order", () =>
  assert.deepEqual(THREAD_STATUSES.map((x) => x.name), ["In progress", "Need you", "Review", "Up next", "Backlog", "No project", "Done", "Idle"]));

test("sidebar: every live session is In progress, one that needs you there too (O8)", () => {
  const b = threadBuckets([s("a", "working"), s("b", "blocked", 2), s("c", null), s("d", "done", 5)], []);
  assert.deepEqual(b.in_progress.map((r) => r.address), ["a", "b", "c", "d"]);
  assert.deepEqual(b.need_you.map((r) => r.address), ["b", "d"]);
});

test("sidebar: cards go to the status of their column; To-do is Up next (O9)", () => {
  const cards = [card("k1", "in_progress"), card("k2", "review"), card("k3", "todo"), card("k4", "backlog"), card("k5", "done")];
  const b = threadBuckets([], cards);
  assert.deepEqual(Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.map((r) => r.card.id)])),
    { in_progress: ["k1"], need_you: [], review: ["k2"], up_next: ["k3"], backlog: ["k4"], no_project: [], done: ["k5"], idle: [] });
});

const wt = (path, branch, on = null) => ({ on, path, branch, folder: "/c/repo" });
const sp = (id, place, extra = {}) => ({ id, name: id, on: null, place, folder: "/c/repo", branch: "main", ...extra });

test("sidebar: git worktree list, without bare or prunable entries", () => {
  const out = "worktree /c/repo/.bare\nbare\n\nworktree /c/repo/main\nHEAD 1\nbranch refs/heads/main\n\nworktree /c/repo/x\nHEAD 2\ndetached\n\nworktree /c/repo/gone\nHEAD 3\nbranch refs/heads/gone\nprunable gitdir file points to non-existent location\n";
  assert.deepEqual(threadParseWorktrees(out), [{ path: "/c/repo/main", branch: "main" }, { path: "/c/repo/x", branch: "" }]);
});

test("sidebar: a folder's worktree is the deepest holding it, on the same machine", () => {
  const list = [wt("/c/repo", "main"), wt("/c/repo/wt-a", "a"), wt("/c/repo", "main", "box")];
  assert.equal(threadWorktreeOf(list, null, "/c/repo/wt-a/src").branch, "a");
  assert.equal(threadWorktreeOf(list, null, "/c/repo/docs"), list[0]);
  assert.equal(threadWorktreeOf(list, "box", "/c/repo/wt-a"), list[2]);
  assert.equal(threadWorktreeOf(list, null, "/c/repo-other"), null);
});

test("sidebar: Idle is the spaces without a session, then the worktrees nothing is open in (A20)", () => {
  const rows = threadIdle({
    spaces: [sp("s1", "/c/repo/wt-a"), sp("s2", "/c/repo/main"), sp("home", "/u/.herdr/dispatcher"), sp("s3", "/tmp/notes", { folder: "/tmp/notes", branch: "" })],
    worktrees: [wt("/c/repo/main", "main"), wt("/c/repo/wt-a", "a"), wt("/c/repo/wt-b", "b"), wt("/c/repo/wt-c", "c")],
    sessions: [{ space: "s2", on: null, cwd: "/c/repo/main" }, { space: "s9", on: null, cwd: "/c/repo/wt-c/src" }],
    home: "/u",
  });
  assert.deepEqual(rows.map((r) => r.key), ["space:s1", "space:s3", "worktree::/c/repo/wt-b"]);
  assert.deepEqual(rows.map((r) => [r.title, r.branch, r.space]), [["s1", "main", "s1"], ["s3", null, "s3"], ["wt-b", "b", null]]);
});

test("sidebar: for-each-ref's lines are branch -> last commit date", () =>
  assert.deepEqual(threadParseBranchDates("main 300\nfeat/a 200\n\nbad\n"), { main: 300, "feat/a": 200 }));

test("sidebar: Idle goes from the most recent activity to the oldest; a space has its worktree's date, none goes last (A20)", () => {
  const dated = (path, branch, at) => ({ ...wt(path, branch), at });
  const rows = threadIdle({
    spaces: [sp("old", "/c/repo/wt-a"), sp("none", "/tmp/notes", { folder: "/tmp/notes", branch: "" }), sp("new", "/c/repo/wt-b/src")],
    worktrees: [dated("/c/repo/wt-a", "a", 100), dated("/c/repo/wt-b", "b", 500), dated("/c/repo/wt-c", "c", 300), dated("/c/repo/wt-d", "", null), dated("/c/repo/wt-e", "e", 300)],
    sessions: [], home: "/u",
  });
  assert.deepEqual(rows.map((r) => r.key), ["space:new", "worktree::/c/repo/wt-c", "worktree::/c/repo/wt-e", "space:old", "space:none", "worktree::/c/repo/wt-d"]);
});

test("sidebar: an Idle row's click goes to its space, else opens one with Pi in the worktree (A20)", () => {
  assert.deepEqual(threadIdleCommands({ space: "s1", path: "/c/repo/wt-a" }), [["space.select", { id: "s1" }]]);
  assert.deepEqual(threadIdleCommands({ space: null, path: "/c/repo/wt-b", on: null }),
    [["space.new", { folder: "/c/repo/wt-b", machine: "", tab: "Pi", argv: ["pi"] }]]);
  assert.deepEqual(threadIdleCommands({ space: null, path: "/w", on: "box" })[0][1].machine, "box");
});

test("sidebar: Idle rows are the last status's", () =>
  assert.deepEqual(threadBuckets([], [], [{ kind: "idle", key: "space:s1" }]).idle.map((r) => r.key), ["space:s1"]));

test("sidebar: Up next in the order the scheduler picks, sessions before cards In progress", () => {
  const b = threadBuckets([s("a", "working")], [card("lo", "todo", { priority: 0 }), card("hi", "todo", { priority: 3 }), card("k", "in_progress")]);
  assert.deepEqual(b.up_next.map((r) => r.card.id), ["hi", "lo"]);
  assert.deepEqual(b.in_progress.map((r) => r.kind), ["session", "card"]);
});

test("sidebar: without the daemon there are no cards, and nothing is made up", () => {
  const b = threadBuckets([], null);
  for (const id of ["review", "up_next", "backlog", "done"]) assert.equal(b[id].length, 0);
});

test("sidebar: a card's folder is its project's repo", () => {
  assert.equal(threadCardFolder(card("k", "todo", { project: JSON.stringify([null, "/c/kraaft/monorepo/.bare"]) })), "/c/kraaft/monorepo");
  assert.equal(threadCardFolder(card("k", "todo", { project: null })), null);
  assert.equal(threadCardFolder(card("k", "todo", { project: "not json" })), null);
});

test("sidebar: agents are sessions; shells and panels aren't (O12)", () => {
  assert.equal(threadIsAgent({ terminal: "t1", app: "pi" }), true);
  assert.equal(threadIsAgent({ terminal: "t1", app: null, program: { agent: true } }), true);
  assert.equal(threadIsAgent({ terminal: "t1", app: null, program: { shell: true } }), false);
  assert.equal(threadIsAgent({ terminal: null, mod: "my-diff", app: null }), false);
});

test("sidebar: the Dispatcher row focuses its Pi when it runs", () => {
  const spaces = [{ id: "s1", folder: "/h/.herdr/dispatcher", tabs: [{ id: "t1" }] }];
  const panes = [{ terminal: "x", app: "pi", cwd: "/h/.herdr/dispatcher", tab: "t1", pane: "p1" }];
  assert.deepEqual(threadDispatcherCommands({ spaces, panes, home: "/h" }), [["space.select", { id: "s1" }], ["tab.select", { id: "t1" }], ["pane.focus", { pane: "p1" }]]);
});
test("sidebar: the Dispatcher row starts Pi in the space on its folder", () =>
  assert.deepEqual(threadDispatcherCommands({ spaces: [{ id: "s1", folder: "/h/.herdr/dispatcher/", tabs: [] }], panes: [], home: "/h" }),
    [["space.select", { id: "s1" }], ["tab.new", { space: "s1", name: "Dispatcher", folder: "/h/.herdr/dispatcher", argv: ["pi", "--role", "dispatcher", "--name", "dispatcher"] }]]));
test("sidebar: the Dispatcher row opens a space for it when there is none", () =>
  assert.deepEqual(threadDispatcherCommands({ spaces: [{ id: "s1", folder: "/h/x", tabs: [] }], panes: [], home: "/h" }),
    [["space.new", { name: "Dispatcher", folder: "/h/.herdr/dispatcher", tab: "Dispatcher", argv: ["pi", "--role", "dispatcher", "--name", "dispatcher"], machine: "" }]]));
test("sidebar: the dispatcher's session is the Dispatcher row, not a row of the list", () => {
  assert.equal(threadIsDispatcher("/h/.herdr/dispatcher", "/h"), true);
  assert.equal(threadIsDispatcher("/h/.herdr/dispatcher/sub", "/h"), true);
  assert.equal(threadIsDispatcher("/h/.herdr/dispatcherwork", "/h"), false);
});

test("sidebar: a session another shown one started is its child row, not a row of its own", () => {
  const terms = [{ address: "a" }, { address: "b", parent: "a" }, { address: "c", parent: "zz" }];
  assert.deepEqual(threadTopSessions([s("a"), s("b"), s("c")], terms).map((x) => x.address), ["a", "c"]);
});
test("sidebar: a session's workers are the live terminals it started", () =>
  assert.deepEqual(threadWorkers([{ address: "w1", parent: "a", state: "live" }, { address: "w2", parent: "a", state: "finished" }, { address: "w3", parent: "b", state: "live" }], "a").map((x) => x.address), ["w1"]));

test("sidebar: the filter keeps a row by its title, its folder's label or a worker's name", () => {
  const row = { kind: "session", title: "fix-login", workers: [{ name: "ui-left" }] };
  assert.equal(threadMatches(row, "monorepo", ""), true);
  assert.equal(threadMatches(row, "monorepo", "login"), true);
  assert.equal(threadMatches(row, "kraaft/monorepo", "kraaft"), true);
  assert.equal(threadMatches(row, "monorepo", "ui-le"), true);
  assert.equal(threadMatches(row, "monorepo", "nixconfig"), false);
  assert.equal(threadMatches({ kind: "card", card: { title: "Gestes" } }, null, "geste"), true);
});
test("sidebar: the filter keeps a row by its branch", () =>
  assert.equal(threadMatches({ kind: "session", title: "x", branch: "feat/ui-left2" }, "nixconfig", "ui-left2"), true));

test("sidebar: the status bar's segments grow with their words, and fill a wide bar exactly (A19)", () => {
  const segs = [["In progress", "5"], ["Done", "9"]];
  const [a, b] = threadBarWidths(segs, 0);
  assert.ok(a > b);
  assert.equal(threadBarWidths(segs, 100).reduce((x, y) => x + y, 0), a + b);
  const wide = threadBarWidths(segs, 400);
  assert.equal(wide.reduce((x, y) => x + y, 0), 400);
  assert.ok(wide[0] > wide[1]);
});
test("sidebar: the focused row is on, its parent and children near, other rows plain (A22)", () => {
  const st = (f) => Object.fromEntries(threadFocus("s", ["w1", "w2"], f));
  assert.deepEqual(st("s"), { s: "on", w1: "near", w2: "near" });
  assert.deepEqual(st("w2"), { s: "near", w1: null, w2: "on" });
  assert.deepEqual(st("other"), { s: null, w1: null, w2: null });
  assert.deepEqual(st(null), { s: null, w1: null, w2: null });
  assert.deepEqual(Object.fromEntries(threadFocus("s", [], "s")), { s: "on" });
});
test("sidebar: a row's second line is its folder's label, then its branch (A18)", () => {
  assert.equal(threadSubLabel("monorepo", "master"), "monorepo · master");
  assert.equal(threadSubLabel("monorepo", null), "monorepo");
  assert.equal(threadSubLabel("Downloads", ""), "Downloads");
  assert.equal(threadSubLabel(null, null), "");
});

// One row per thread (phase 3): the card's thread.terminal is its Pi's address.
const thread = (terminal, extra = {}) => ({ slug: "s", folder: "/c/repo/wt-a", branch: "feat/a", terminal, space: "sp1", session: "x", ...extra });
const live = (address, status, extra = {}) => ({ ...s(address, status), title: "phase-3-slug", folder: "/c/repo", branch: "main", workers: [], ...extra });

test("sidebar: an In progress card and its Pi session are one row, under the card's column", () => {
  const b = threadBuckets([live("t1n2", "working", { workers: [{ address: "w1" }] })],
    [card("k35", "in_progress", { title: "Phase 3", line: "writing tests", thread: thread("t1n2") })]);
  assert.equal(b.in_progress.length, 1);
  const r = b.in_progress[0];
  assert.deepEqual([r.kind, r.address, r.title, r.status, r.branch, r.folder, r.line], ["session", "t1n2", "Phase 3", "working", "feat/a", "/c/repo", "writing tests"]);
  assert.deepEqual(r.workers.map((w) => w.address), ["w1"]);
});

test("sidebar: a Review thread whose Pi lives is a Review row only, workers below it", () => {
  const b = threadBuckets([live("t9", "idle", { workers: [{ address: "w1" }] })], [card("k9", "review", { title: "Done-ish", thread: thread("t9") })]);
  assert.equal(b.in_progress.length, 0);
  assert.deepEqual(b.review.map((r) => [r.kind, r.address, r.title, r.workers.length]), [["session", "t9", "Done-ish", 1]]);
});

test("sidebar: the status line shows for In progress threads only", () => {
  const b = threadBuckets([live("t9", "idle")], [card("k9", "review", { line: "waiting", thread: thread("t9") })]);
  assert.equal(b.review[0].line ?? null, null);
  const c = threadBuckets([], [card("k1", "in_progress", { line: "hi", thread: thread("gone") })]);
  assert.equal(c.in_progress[0].card.line, "hi");
});

test("sidebar: a session with no card stays under In progress; a card whose Pi is gone stays a card row", () => {
  const b = threadBuckets([live("a", "working")], [card("k1", "in_progress", { thread: thread("gone") })]);
  assert.deepEqual(b.in_progress.map((r) => r.kind), ["session", "card"]);
});

test("sidebar: a thread that needs you keeps its place and is in Need you once (O8)", () => {
  const cards = [card("k1", "in_progress", { title: "T1", needsYou: true, thread: thread("a") }), card("k2", "in_progress", { title: "T2", needsYou: true, thread: thread("gone") })];
  const b = threadBuckets([live("a", "blocked", { seq: 1 })], cards);
  assert.deepEqual(b.in_progress.map((r) => r.title ?? r.card.title), ["T1", "T2"]);
  assert.deepEqual(b.need_you.map((r) => r.title ?? r.card.title), ["T1", "T2"]);
});

test("sidebar: proposals that need you are in Need you", () => {
  const b = threadBuckets([], [], [], [{ id: "p1", title: "P", needsYou: true }, { id: "p2", title: "Q", needsYou: false }]);
  assert.deepEqual(b.need_you.map((r) => [r.kind, r.proposal.id]), [["proposal", "p1"]]);
});

const prop = (id, parent, state = "judging", extra = {}) => ({ id, parent, title: "T" + id, state, decidedBy: null, reason: null, overridden: false, card: null, needsYou: false, ...extra });

test("sidebar: a thread's proposals are its child rows, wherever the thread is (A12)", () => {
  const cards = [card("k1", "in_progress", { thread: thread("a") }), card("k2", "review", { thread: thread("gone") }), card("k3", "done")];
  const b = threadBuckets([live("a", "working")], cards, [], [prop("p1", "k1"), prop("p2", "k2", "accepted", { card: "k9" }), prop("p3", "k3", "dismissed"), prop("p4", "k1", "dismissed")]);
  assert.deepEqual(b.in_progress[0].proposals.map((p) => p.id), ["p1", "p4"]);
  assert.deepEqual(b.review[0].proposals.map((p) => p.id), ["p2"]);
  assert.deepEqual(b.done[0].proposals.map((p) => p.id), ["p3"]);
});

test("sidebar: a proposal that needs you shows under its thread in Need you (O8)", () => {
  const cards = [card("k1", "in_progress", { title: "T1", thread: thread("a") })];
  const b = threadBuckets([live("a", "working")], cards, [], [prop("p1", "k1", "judging", { needsYou: true }), prop("p2", "k1", "judging")]);
  assert.deepEqual(b.need_you.map((r) => [r.kind, r.title, r.proposals.map((p) => p.id)]), [["session", "T1", ["p1", "p2"]]]);
  assert.equal(b.need_you.length, 1);
});

test("sidebar: a proposal that needs you and whose thread is gone stays alone in Need you", () => {
  const b = threadBuckets([], [], [], [prop("p1", "nope", "judging", { needsYou: true })]);
  assert.deepEqual(b.need_you.map((r) => [r.kind, r.proposal.id]), [["proposal", "p1"]]);
});

test("sidebar: a thread in Need you once even if both it and its proposal wait", () => {
  const cards = [card("k1", "in_progress", { needsYou: true, thread: thread("a") })];
  const b = threadBuckets([live("a", "blocked", { seq: 1 })], cards, [], [prop("p1", "k1", "judging", { needsYou: true })]);
  assert.equal(b.need_you.length, 1);
});

test("sidebar: a proposal's decision words, and the gestures its state allows (I2)", () => {
  assert.equal(threadProposalDecision(prop("p", "k", "judging")), "judging");
  assert.equal(threadProposalDecision(prop("p", "k", "accepted", { card: "k12" })), "→ k12");
  assert.equal(threadProposalDecision(prop("p", "k", "accepted")), "accepted");
  assert.equal(threadProposalDecision(prop("p", "k", "dismissed")), "dismissed");
  assert.deepEqual(threadProposalGestures("judging"), ["accept", "dismiss"]);
  assert.deepEqual(threadProposalGestures("accepted"), ["dismiss"]);
  assert.deepEqual(threadProposalGestures("dismissed"), ["accept"]);
});

test("sidebar: the proposal command is proposal:<pid>:<accept|dismiss>, as an override", () => {
  assert.deepEqual(threadProposalCommand("proposal:p3:accept"), { id: "p3", to: "accepted" });
  assert.deepEqual(threadProposalCommand("proposal:p3:dismiss"), { id: "p3", to: "dismissed" });
  assert.equal(threadProposalCommand("proposal:p3:nope"), null);
  assert.equal(threadProposalCommand("status:x"), null);
});

test("sidebar: the gestures a card's column allows, two at most (E21)", () => {
  const to = (c) => threadCardGestures(c).map((g) => [g.id, g.to]);
  assert.deepEqual(to("todo"), [["start", "in_progress"], ["backlog", "backlog"]]);
  assert.deepEqual(to("backlog"), [["start", "in_progress"], ["upnext", "todo"]]);
  assert.deepEqual(to("in_progress"), [["stop", "backlog"]]);
  assert.deepEqual(to("review"), [["back", "todo"], ["done", "done"]]);
  assert.deepEqual(to("done"), [["reopen", "todo"]]);
  assert.deepEqual(to("nope"), []);
  for (const c of ["todo", "backlog", "in_progress", "review", "done"]) assert.ok(threadCardGestures(c).length <= 2);
  assert.deepEqual(threadCardGestures("todo").map((g) => g.tip), ["Start", "To backlog"]);
});

test("sidebar: the card command is card:<id>:<column>, as a move; new is no card", () => {
  assert.deepEqual(threadCardCommand("card:k3:backlog"), { id: "k3", column: "backlog" });
  assert.deepEqual(threadCardCommand("card:k3:in_progress"), { id: "k3", column: "in_progress" });
  assert.equal(threadCardCommand("card:k3:nowhere"), null);
  assert.equal(threadCardCommand("card::todo"), null);
  assert.equal(threadCardCommand("new"), null);
});

const quick = (id, q = {}, extra = {}) => card(id, "in_progress", { quick: { kept: false, answeredAt: null, clearedAt: null, ...q }, ...extra });

test("sidebar: quick-threads are under No project, not in a column; cleared ones are gone (E23)", () => {
  const cards = [quick("q1", {}, { createdAt: 1 }), quick("q2", { answeredAt: 5 }, { createdAt: 2 }), quick("q3", { clearedAt: 9, answeredAt: 5 }, { column: "done" }), card("k1", "in_progress")];
  const b = threadBuckets([], cards);
  assert.deepEqual(b.no_project.map((r) => r.card.id), ["q2", "q1"]);
  assert.deepEqual(b.in_progress.map((r) => r.card.id), ["k1"]);
  assert.deepEqual(b.done, []);
});

test("sidebar: a quick-thread's state in the model's words, Keep only once answered (E23)", () => {
  assert.equal(threadQuickState(quick("a")), "running");
  assert.equal(threadQuickState(quick("a", {}, { needsYou: true })), "needs you");
  assert.equal(threadQuickState(quick("a", { answeredAt: 1 })), "answered");
  assert.equal(threadQuickState(quick("a", { answeredAt: 1, kept: true })), "kept");
  assert.deepEqual(threadQuickGestures(quick("a")).map((g) => g.id), []);
  assert.deepEqual(threadQuickGestures(quick("a", { answeredAt: 1 })).map((g) => g.id), ["keep"]);
  assert.deepEqual(threadQuickGestures(quick("a", { answeredAt: 1, kept: true })), []);
  assert.deepEqual(threadQuickCommand("quick:keep:k7"), { id: "k7" });
  assert.equal(threadQuickCommand("quick:keep:"), null);
  assert.equal(threadIsQuick(card("k1", "todo")), false);
  assert.equal(threadIsQuick({ quick: null }), false);
});

test("sidebar: a quick-thread whose Pi runs is its session's row, with no folder label (E23)", () => {
  const c = quick("q1", { answeredAt: 1 }, { thread: { terminal: "a", folder: "/h/.herdr/threads/q", branch: null } });
  const b = threadBuckets([s("a", "done")], [c]);
  assert.equal(b.no_project[0].kind, "session");
  assert.equal(b.no_project[0].folder, null);
  assert.deepEqual(b.in_progress, []);
});

test("a card row's click resumes an In progress thread with a session; anything else opens its dialog", () => {
  const thread = { slug: "s", folder: "/f", terminal: "t1", session: "36a02677-ed7f-41f6-9150-ad6e3f1840f9" };
  assert.equal(threadCardOpens({ column: "in_progress", launch: "thread", thread }), true);
  assert.equal(threadCardOpens({ column: "in_progress", launch: "thread", thread: { ...thread, session: null } }), false, "no session: a new one would start");
  assert.equal(threadCardOpens({ column: "in_progress", launch: "thread", thread: null }), false, "being started");
  assert.equal(threadCardOpens({ column: "review", launch: "thread", thread }), false);
  assert.equal(threadCardOpens({ column: "in_progress", launch: "orchestrator", thread }), false);
});

test("a background command Pi started is told from a worker, and shows as running", () => {
  const cmd = { address: "c1", parent: "a", state: "live", status: null, argv: ["/usr/bin/env", "PI_SHELL_ENV=background", "/bin/zsh", "-lic", "…", "pi-background", "pnpm test"] };
  const pi = { address: "w1", parent: "a", state: "live", status: "done", argv: ["pi", "--role", "worker"] };
  assert.equal(threadIsCommand(cmd), true);
  assert.equal(threadIsCommand(pi), false);
  assert.equal(threadIsCommand({ address: "x" }), false);
  assert.equal(threadWorkerStatus(cmd), "working");
  assert.equal(threadWorkerStatus(pi), "done");
  assert.equal(threadWorkerStatus({ ...pi, status: "idle" }), null);
});
