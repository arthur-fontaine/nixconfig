import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionList, attentionNext, attentionWants, attentionRegistry, attentionTargets, attentionAfter } from "../attention.js";

const a = (address, status, seq, focused = false) => ({ address, status, seq, focused });

test("attention: blocked first, then done, each most recent first; working and idle left out", () =>
  assert.deepEqual(attentionList([a("w", "working", 9), a("d1", "done", 5), a("b1", "blocked", 1), a("d2", "done", 7), a("i", "idle", 8), a("b2", "blocked", 3)]).map((x) => x.address),
    ["b2", "b1", "d2", "d1"]));
test("attention: jump goes to the first one not focused", () =>
  assert.equal(attentionNext([a("b", "blocked", 3, true), a("d", "done", 1)]).address, "d"));
test("attention: jump stays on the focused one when it is the only one", () =>
  assert.equal(attentionNext([a("b", "blocked", 3, true)]).address, "b"));
test("attention: nothing to jump to", () => assert.equal(attentionNext([a("w", "working", 1)]), null));
test("attention: a status without seq still sorts", () =>
  assert.deepEqual(attentionList([{ address: "x", status: "done" }, a("y", "blocked")]).map((x) => x.address), ["y", "x"]));
test("attention: which statuses want the person", () => {
  for (const s of ["blocked", "done"]) assert.equal(attentionWants(s), true);
  for (const s of ["working", "idle", null, undefined]) assert.equal(attentionWants(s), false);
});

const card = (id, column, extra = {}) => ({ id, column, needsYou: false, thread: null, ...extra });
const reg = (cards, proposals = []) => attentionRegistry(cards, proposals);

test("attention: the registry digest keeps what jump needs, and only the cards and proposals that matter", () =>
  assert.deepEqual(reg([card("c1", "review", { thread: { terminal: "t1" } }), card("c2", "todo"), card("c3", "in_progress", { needsYou: true })], [{ id: "p1", parent: "c2", needsYou: true, state: "judging" }, { id: "p2", parent: "c2", needsYou: false, state: "accepted" }]),
    { cards: [{ id: "c1", column: "review", needsYou: false, address: "t1" }, { id: "c3", column: "in_progress", needsYou: true, address: null }], proposals: [{ id: "p1", parent: "c2" }] }));

test("attention: needs you first (agents, then cards, then proposals), then reviews", () => {
  const r = reg([card("rev", "review"), card("need", "in_progress", { needsYou: true })], [{ id: "p", parent: "rev", needsYou: true }]);
  assert.deepEqual(attentionTargets([a("d", "done", 1), a("b", "blocked", 2)], r).map((x) => x.key),
    ["agent:b", "agent:d", "card:need", "proposal:p", "card:rev"]);
});
test("attention: a card whose Pi is already listed as an agent is not listed twice", () => {
  const r = reg([card("c", "review", { needsYou: true, thread: { terminal: "b" } })]);
  assert.deepEqual(attentionTargets([a("b", "blocked", 2)], r).map((x) => x.key), ["agent:b"]);
});
test("attention: a review card with a live Pi focuses its pane, else opens the card", () => {
  const r = reg([card("c1", "review", { thread: { terminal: "live" } }), card("c2", "review", { thread: { terminal: "gone" } })]);
  assert.deepEqual(attentionTargets([a("live", "idle", 1)], r).map((x) => [x.key, x.address ?? null]), [["card:c1", "live"], ["card:c2", null]]);
});
test("attention: a proposal opens its parent card, under Need you", () => {
  const t = attentionTargets([], reg([card("c", "todo")], [{ id: "p", parent: "c", needsYou: true }]))[0];
  assert.deepEqual([t.key, t.card, t.bucket], ["proposal:p", "c", "need_you"]);
});
test("attention: repeated jumps advance, then wrap", () => {
  const list = attentionTargets([a("b", "blocked", 2)], reg([card("r", "review")]));
  assert.equal(attentionAfter(list, null, null).key, "agent:b");
  assert.equal(attentionAfter(list, "agent:b", null).key, "card:r");
  assert.equal(attentionAfter(list, "card:r", null).key, "agent:b");
});
test("attention: the focused agent is where the walk is when jump has not moved yet", () => {
  const list = attentionTargets([a("b", "blocked", 2, true), a("d", "done", 1)], reg([]));
  assert.equal(attentionAfter(list, null, "b").key, "agent:d");
});
test("attention: a last stop that left the list starts over; nothing gives null", () => {
  const list = attentionTargets([a("b", "blocked", 2)], reg([]));
  assert.equal(attentionAfter(list, "card:gone", null).key, "agent:b");
  assert.equal(attentionAfter([], null, null), null);
});
