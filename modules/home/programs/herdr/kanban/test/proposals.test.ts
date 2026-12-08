// E16: a thread proposes a new thread. The registry records it (judging) and returns at once;
// E17's judge decides it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";

const temp = () => mkdtempSync(join(tmpdir(), "kanban-proposals-"));
// The store writes a moment after each change: let it finish before the folder goes.
const stores: Store[] = [];
const open = (dir: string, now?: () => number) => { const s = new Store(dir, now); stores.push(s); return s; };
const done = async (dir: string) => { for (const s of stores.splice(0)) await s.flush(); rmSync(dir, { recursive: true, force: true }); };

test("a proposal is recorded as judging, under its parent card, in the parent's project by default", async () => {
  const dir = temp();
  try {
    const s = open(dir, () => 1000);
    const parent = s.create({ title: "Fix login", launch: "thread", project: null });
    s.update(parent.id, { project: "proj-key" });
    const p = s.propose(parent.id, { title: "  Migrate the   auth DB ", brief: "The schema is old; not my task." });
    assert.deepEqual(p, {
      id: "p1", parent: parent.id, title: "Migrate the auth DB", brief: "The schema is old; not my task.", project: "proj-key", factors: null,
      state: "judging", createdAt: 1000, decidedBy: null, reason: null, at: null, overridden: false, card: null, tries: 0, triedAt: null, error: null,
    });
    const q = s.propose(parent.id, { title: "Bench it", brief: "x", project: null, factors: { ramGB: 8, when: ["after the demo"] } });
    assert.equal(q.id, "p2");
    assert.equal(q.project, null);
    assert.deepEqual(q.factors, { ramGB: 8, when: ["after the demo"] });
    await s.flush();
    const again = open(dir);
    assert.deepEqual(again.proposals().map((x) => x.id), ["p1", "p2"]);
    assert.equal(again.propose(parent.id, { title: "Third", brief: "y" }).id, "p3", "ids go on after a restart");
  } finally { await done(dir); }
});

test("the same title from the same card while it is judged is one proposal", async () => {
  const dir = temp();
  try {
    const s = open(dir);
    const parent = s.create({ title: "Fix login" });
    const a = s.propose(parent.id, { title: "Migrate the DB", brief: "x" });
    const b = s.propose(parent.id, { title: "migrate the db", brief: "y" });
    assert.equal(a, b);
    assert.equal(s.proposals().length, 1);
    s.patchProposal(a.id, { state: "dismissed" });
    assert.equal(s.propose(parent.id, { title: "Migrate the DB", brief: "x" }).id, "p2", "once decided, a new one");
  } finally { await done(dir); }
});

test("a proposal needs a known card, a title and a brief; its conditions are checked as a card's", async () => {
  const dir = temp();
  try {
    const s = open(dir);
    const parent = s.create({ title: "Fix login" });
    assert.throws(() => s.propose("k99", { title: "x", brief: "y" }), /no card k99/);
    assert.throws(() => s.propose(parent.id, { title: " ", brief: "y" }), /needs a title/);
    assert.throws(() => s.propose(parent.id, { title: "x" }), /needs a brief/);
    assert.throws(() => s.propose(parent.id, { title: "x", brief: "y", column: "todo" } as any), /unknown field column/);
    assert.throws(() => s.propose(parent.id, { title: "x", brief: "y", factors: { after: ["nope"] } }), /isn't a card id/);
    assert.equal(s.proposals().length, 0);
  } finally { await done(dir); }
});

test("a state saved before proposals existed loads with none", async () => {
  const dir = temp();
  try {
    writeFileSync(join(dir, "state.json"), JSON.stringify({ next: 3, cards: [], settings: {}, projects: [], clients: [] }));
    const s = open(dir);
    assert.deepEqual(s.proposals(), []);
    const parent = s.create({ title: "x" });
    assert.equal(parent.id, "k3");
    assert.equal(s.propose(parent.id, { title: "y", brief: "z" }).id, "p1");
  } finally { await done(dir); }
});
