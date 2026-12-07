import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalSplitHost, terminalSplitOf, terminalSplitStep, terminalSplitTip, terminalSplitsLive } from "../terminal.js";

const pi = { pane: "p1", tab: "t1", terminal: "a1", app: "pi", cwd: "/repo" };
const split = { pane: "p2", tab: "t1", terminal: "a2", app: null, cwd: "/repo" };
const diff = { pane: "p3", tab: "t1", terminal: null, mod: "nix-diff" };
const other = { pane: "p9", tab: "t2", terminal: "a9", cwd: "/elsewhere" };

test("no split yet: a press opens one under the focused session pane", () => {
  assert.deepEqual(terminalSplitStep({ panes: [pi, other], tab: "t1", focusedPane: "p1", splits: {} }), { open: pi });
});

test("focus outside the tab's terminals: the split goes under its first terminal pane", () => {
  assert.equal(terminalSplitHost([diff, pi], "t1", "p3", null), pi);
  assert.equal(terminalSplitHost([diff, pi], "t1", null, null), pi);
  assert.equal(terminalSplitHost([diff], "t1", "p3", null), diff);
  assert.equal(terminalSplitHost([other], "t1", null, null), null);
});

test("a split that isn't focused is focused; a focused one is closed (the toggle)", () => {
  const splits = { t1: "a2" };
  assert.deepEqual(terminalSplitStep({ panes: [pi, split], tab: "t1", focusedPane: "p1", splits }), { focus: "p2" });
  assert.deepEqual(terminalSplitStep({ panes: [pi, split], tab: "t1", focusedPane: "p2", splits }), { close: "p2" });
});

test("a split closed some other way, or recorded for another tab, doesn't count", () => {
  assert.equal(terminalSplitOf([pi], "t1", { t1: "a2" }), null);
  assert.equal(terminalSplitOf([pi, split], "t2", { t2: "a2" }), null);
  assert.deepEqual(terminalSplitStep({ panes: [pi], tab: "t1", focusedPane: "p1", splits: { t1: "a2" } }), { open: pi });
});

test("the split is found by its terminal, so a pane id changed by Herdr keeps it", () => {
  assert.equal(terminalSplitOf([pi, { ...split, pane: "p2-adopted" }], "t1", { t1: "a2" })?.pane, "p2-adopted");
});

test("a tab with no pane: nothing to do", () => {
  assert.equal(terminalSplitStep({ panes: [other], tab: "t1", focusedPane: null, splits: {} }), null);
});

test("records of closed panes are dropped", () => {
  assert.deepEqual(terminalSplitsLive({ t1: "a2", t2: "gone" }, [pi, split, other, diff]), { t1: "a2" });
  assert.deepEqual(terminalSplitsLive(undefined, []), {});
});

test("the tooltip says what a press does, where, on which machine, and the key", () => {
  assert.equal(terminalSplitTip({ open: pi }, { folder: "/repo", machine: null, key: "⌃⇧S" }), "Open a terminal below the session, in /repo (⌃⇧S)");
  assert.equal(terminalSplitTip({ open: pi }, { folder: "/srv", machine: "box", key: null }), "Open a terminal below the session, in /srv on box");
  assert.equal(terminalSplitTip({ focus: "p2" }, { key: "⌃⇧S" }), "Go to the terminal below the session (⌃⇧S)");
  assert.equal(terminalSplitTip({ close: "p2" }, {}), "Close the terminal below the session");
  assert.equal(terminalSplitTip(null, {}), "No session to open a terminal under");
});
