import assert from "node:assert/strict";
import { test } from "node:test";
import { THREAD_STATUSES, threadBuckets, threadHomeCommands, threadIsAgent, threadIsHome, threadCardFolder, threadTopSessions, threadWorkers, threadMatches, threadSubLabel, threadBarWidths, threadFocus } from "../model.js";

const s = (address, status, seq = 0) => ({ address, status, seq, title: address });
const card = (id, column, extra = {}) => ({ id, column, title: id, priority: 1, createdAt: 0, movedAt: 0, ...extra });

test("sidebar: the bar's statuses, in A15's order", () =>
  assert.deepEqual(THREAD_STATUSES.map((x) => x.name), ["In progress", "Need you", "Review", "Up next", "Backlog", "Done"]));

test("sidebar: every live session is In progress, one that needs you there too (O8)", () => {
  const b = threadBuckets([s("a", "working"), s("b", "blocked", 2), s("c", null), s("d", "done", 5)], []);
  assert.deepEqual(b.in_progress.map((r) => r.address), ["a", "b", "c", "d"]);
  assert.deepEqual(b.need_you.map((r) => r.address), ["b", "d"]);
});

test("sidebar: cards go to the status of their column; To-do is Up next (O9)", () => {
  const cards = [card("k1", "in_progress"), card("k2", "review"), card("k3", "todo"), card("k4", "backlog"), card("k5", "done")];
  const b = threadBuckets([], cards);
  assert.deepEqual(Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.map((r) => r.card.id)])),
    { in_progress: ["k1"], need_you: [], review: ["k2"], up_next: ["k3"], backlog: ["k4"], done: ["k5"] });
});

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
  assert.equal(threadIsAgent({ terminal: null, mod: "nix-diff", app: null }), false);
});

test("sidebar: the Herdr row focuses its Pi when it runs", () => {
  const spaces = [{ id: "s1", folder: "/h/.herdr/home", tabs: [{ id: "t1" }] }];
  const panes = [{ terminal: "x", app: "pi", cwd: "/h/.herdr/home", tab: "t1", pane: "p1" }];
  assert.deepEqual(threadHomeCommands({ spaces, panes, home: "/h" }), [["space.select", { id: "s1" }], ["tab.select", { id: "t1" }], ["pane.focus", { pane: "p1" }]]);
});
test("sidebar: the Herdr row starts Pi in the space on its folder", () =>
  assert.deepEqual(threadHomeCommands({ spaces: [{ id: "s1", folder: "/h/.herdr/home/", tabs: [] }], panes: [], home: "/h" }),
    [["space.select", { id: "s1" }], ["tab.new", { space: "s1", name: "Herdr", folder: "/h/.herdr/home", argv: ["pi", "--name", "Herdr"] }]]));
test("sidebar: the Herdr row opens a space for it when there is none", () =>
  assert.deepEqual(threadHomeCommands({ spaces: [{ id: "s1", folder: "/h/x", tabs: [] }], panes: [], home: "/h" }),
    [["space.new", { name: "Herdr", folder: "/h/.herdr/home", tab: "Herdr", argv: ["pi", "--name", "Herdr"], machine: "" }]]));
test("sidebar: the home session is the Herdr row, not a row of the list", () => {
  assert.equal(threadIsHome("/h/.herdr/home", "/h"), true);
  assert.equal(threadIsHome("/h/.herdr/home/sub", "/h"), true);
  assert.equal(threadIsHome("/h/.herdr/homework", "/h"), false);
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
test("sidebar: the focused row is on, its family near, other rows plain (A22)", () => {
  const st = (f) => Object.fromEntries(threadFocus("s", ["w1", "w2"], f));
  assert.deepEqual(st("s"), { s: "on", w1: "near", w2: "near" });
  assert.deepEqual(st("w2"), { s: "near", w1: "near", w2: "on" });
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
