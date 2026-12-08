// E16: a thread proposes a new thread. The registry records it (judging) and returns at once.
// E17: the dispatcher's stateless judge decides it on a pass (A12), and the person may reverse it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Kanban } from "../src/kanban.ts";
import { PROPOSAL_MAX_TRIES, PROPOSAL_RETRY_MS, type ProposalJudge, type ProposalQuestion } from "../src/judge.ts";
import type { ThreadHost } from "../src/thread.ts";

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
      state: "judging", createdAt: 1000, decidedBy: null, reason: null, at: null, overridden: false, card: null, tries: 0, triedAt: null, error: null, needsYou: false,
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

// A registry whose clock and proposal judge the test holds, with a running thread card k1.
async function registry(answer: (q: ProposalQuestion) => Promise<{ accept: boolean; reason: string }>, dir = temp()) {
  const clock = { now: 1_800_000_000_000 };
  const calls: ProposalQuestion[] = [];
  const conditions: string[] = [];
  const host: ThreadHost = {
    async open(slug) { return { terminal: `t-${slug}`, space: null }; },
    async running() { return false; }, async focus() {}, async terminals() { return []; }, async kill() {},
  };
  const proposalJudge: ProposalJudge = (q) => { calls.push(q); return answer(q); };
  const k = new Kanban({
    dir, log: () => {}, ram: async () => 64, threads: host, home: join(dir, "home"), now: () => clock.now, proposalJudge,
    judge: async (q) => { conditions.push(q.condition); return { met: false, reason: "no" }; },
    herdr: { ls: async () => null, send: async () => { throw new Error("no"); }, start: async () => { throw new Error("no"); } },
  });
  const passes = async (n: number) => { for (let i = 0; i < n; i++) { await k.tick(); await k.settled(); } };
  let parent = k.store.cards().find((c) => c.title === "Fix the login form");
  if (!parent) {
    parent = k.create({ title: "Fix the login form", prompt: "The submit button does nothing.", launch: "thread", column: "todo", priority: 2 });
    await passes(1);
  }
  return { k, clock, calls, conditions, passes, parent: k.store.get(parent.id)!, done: async () => { await k.settled(); await k.store.flush(); rmSync(dir, { recursive: true, force: true }); } };
}

// Proposed with a condition that holds it in To-do (its parent isn't done), so it doesn't start.
const held = { after: ["k1"] };

test("the judge accepts: an Up next thread card naming its parent and the reason; one call", async () => {
  const r = await registry(async () => ({ accept: true, reason: "A separate task, and no open thread covers it." }));
  try {
    assert.equal(r.parent.thread?.slug, "fix-the-login-form");
    const p = r.k.propose(r.parent.id, { title: "Migrate the auth DB", brief: "The users table lacks an index.", factors: { ...held, ramGB: 2 } });
    assert.equal(p.state, "judging");
    await r.passes(10);
    assert.equal(r.calls.length, 1, "asked once");
    assert.equal(r.calls[0].parent?.id, r.parent.id);
    assert.deepEqual(r.calls[0].open.map((c) => c.id), [], "the parent isn't among the open threads");
    const done = r.k.store.proposal(p.id)!;
    assert.equal(done.state, "accepted");
    assert.equal(done.decidedBy, "judge");
    assert.equal(done.reason, "A separate task, and no open thread covers it.");
    assert.equal(done.at, r.clock.now);
    const card = r.k.store.get(done.card!)!;
    assert.equal(card.column, "todo");
    assert.equal(card.launch, "thread");
    assert.equal(card.priority, 2);
    assert.equal(card.title, "Migrate the auth DB");
    assert.match(card.prompt, /^The users table lacks an index\.\n\nProposed by @fix-the-login-form \(card k1\), while on "Fix the login form"\. Accepted by the dispatcher's judge: A separate task/);
    assert.deepEqual([card.factors?.after, card.factors?.ramGB], [["k1"], 2]);
    assert.deepEqual(card.waiting, ["after k1: it is in progress"]);
  } finally { await r.done(); }
});

test("the judge dismisses: the reason is kept, nothing is made", async () => {
  const r = await registry(async () => ({ accept: false, reason: "A step of the login fix itself." }));
  try {
    const p = r.k.propose(r.parent.id, { title: "Restyle the button", brief: "x" });
    await r.passes(5);
    const done = r.k.store.proposal(p.id)!;
    assert.deepEqual([done.state, done.decidedBy, done.reason, done.card], ["dismissed", "judge", "A step of the login fix itself.", null]);
    assert.equal(r.k.store.cards().length, 1);
  } finally { await r.done(); }
});

test("a judge that gives no decision leaves it judging: asked again at the next pass, then every 5 minutes", async () => {
  let fail = true;
  const r = await registry(async () => { if (fail) throw new Error("exit 1: 429 rate limited"); return { accept: true, reason: "fine" }; });
  try {
    const p = r.k.propose(r.parent.id, { title: "Bench it", brief: "x", factors: held });
    await r.passes(20);
    assert.equal(r.calls.length, 2, "20 passes: the first call and one retry");
    const waiting = r.k.store.proposal(p.id)!;
    assert.deepEqual([waiting.state, waiting.tries, waiting.card], ["judging", 2, null]);
    assert.match(waiting.error!, /couldn't answer \(exit 1: 429/);
    r.clock.now += PROPOSAL_RETRY_MS - 1000;
    await r.passes(5);
    assert.equal(r.calls.length, 2);
    r.clock.now += 2000;
    fail = false;
    await r.passes(5);
    assert.equal(r.calls.length, 3);
    assert.deepEqual([r.k.store.proposal(p.id)!.state, r.k.store.proposal(p.id)!.error], ["accepted", null]);
  } finally { await r.done(); }
});

test("proposals go to the judge before conditions, one call at a time; a restart asks a judging one again", async () => {
  let release!: () => void;
  const r = await registry((q) => new Promise((ok) => { release = () => ok({ accept: false, reason: `no ${q.proposal.id}` }); }));
  try {
    const c = r.k.create({ title: "Waits for a condition", launch: "thread" });
    r.k.update(c.id, { factors: { when: ["when it rains"] } });
    r.k.move(c.id, "todo");
    const p = r.k.propose(r.parent.id, { title: "A", brief: "x" });
    await r.k.tick();
    await r.k.tick();
    assert.deepEqual([r.calls.length, r.conditions.length], [1, 0]);
    release();
    await r.k.settled();
    await r.passes(1);
    assert.deepEqual([r.calls.length, r.conditions.length], [1, 1]);
    assert.equal(r.k.store.proposal(p.id)!.state, "dismissed");
  } finally { await r.done(); }

  const dir = temp();
  const s = open(dir);
  const parent = s.create({ title: "Fix the login form", launch: "thread" });
  s.propose(parent.id, { title: "B", brief: "x" });
  await s.flush();
  const again = await registry(async () => ({ accept: false, reason: "no" }), dir);
  try {
    await again.passes(1);
    assert.equal(again.calls.length, 1);
    assert.equal(again.k.store.proposal("p1")!.state, "dismissed");
  } finally { await again.done(); stores.splice(0); }
});

test("the person reverses the judge either way; a late verdict after their decision is dropped", async () => {
  let answer = { accept: true, reason: "ok" };
  const r = await registry(async () => answer);
  try {
    const p = r.k.propose(r.parent.id, { title: "Migrate the auth DB", brief: "x", factors: held });
    await r.passes(2);
    const made = r.k.store.proposal(p.id)!.card!;
    // accepted → dismissed: its card hadn't started, it goes.
    const off = r.k.override(p.id, "dismissed");
    assert.equal(off.note, `removed card ${made}, which hadn't started`);
    assert.deepEqual([off.proposal.state, off.proposal.decidedBy, off.proposal.overridden, off.proposal.card], ["dismissed", "arthur", true, null]);
    assert.match(off.proposal.reason!, /reversed by the person \(the judge said: ok\)/);
    assert.equal(r.k.store.get(made), undefined);
    assert.throws(() => r.k.override(p.id, "dismissed"), /p1 is dismissed already/);
    // dismissed → accepted: a card again, said to be the person's.
    const on = r.k.override(p.id, "accepted", "I want it after all");
    assert.deepEqual([on.proposal.state, on.proposal.decidedBy, on.proposal.overridden, on.proposal.reason], ["accepted", "arthur", true, "I want it after all"]);
    assert.match(r.k.store.get(on.proposal.card!)!.prompt, /Accepted by the person: I want it after all$/);

    // A dismissed one reversed: its card starts; dismissing it again leaves the started card.
    answer = { accept: false, reason: "too close to k1" };
    const q = r.k.propose(r.parent.id, { title: "Another", brief: "y" });
    await r.passes(2);
    assert.equal(r.k.store.proposal(q.id)!.state, "dismissed");
    const back = r.k.override(q.id, "accepted");
    await r.passes(2);
    const started = r.k.store.get(back.proposal.card!)!;
    assert.equal(started.column, "in_progress");
    const again = r.k.override(q.id, "dismissed");
    assert.equal(again.note, `card ${started.id} has started (in progress): stop it as any other`);
    assert.equal(r.k.store.get(started.id)?.column, "in_progress");

    assert.throws(() => r.k.override("p99", "accepted"), /no proposal p99/);
    assert.throws(() => r.k.override(q.id, "maybe"), /accepted or dismissed/);
  } finally { await r.done(); }

  let release!: () => void;
  const late = await registry(() => new Promise((ok) => { release = () => ok({ accept: false, reason: "late" }); }));
  try {
    const p = late.k.propose(late.parent.id, { title: "Z", brief: "z", factors: held });
    await late.k.tick();
    assert.equal(late.calls.length, 1);
    late.k.override(p.id, "accepted", "mine");
    release();
    await late.k.settled();
    const kept = late.k.store.proposal(p.id)!;
    assert.deepEqual([kept.state, kept.decidedBy, kept.reason, kept.overridden], ["accepted", "arthur", "mine", false]);
    assert.equal(late.k.store.cards().filter((c) => c.title === "Z").length, 1);
  } finally { await late.done(); }
});

test("after 5 calls without a decision the judge isn't asked again: the proposal needs the person, until they decide", async () => {
  const r = await registry(async () => { throw new Error("exit 1: 429 rate limited"); });
  try {
    const p = r.k.propose(r.parent.id, { title: "Bench it", brief: "x", factors: held });
    for (let i = 0; i < 40; i++) { await r.passes(3); r.clock.now += PROPOSAL_RETRY_MS; }
    assert.equal(PROPOSAL_MAX_TRIES, 5);
    assert.equal(r.calls.length, 5, "5 calls over 3 hours, then none");
    const stuck = r.k.store.proposal(p.id)!;
    assert.deepEqual([stuck.state, stuck.tries, stuck.needsYou, stuck.card], ["judging", 5, true, null]);
    const decided = r.k.override(p.id, "accepted", "go").proposal;
    assert.deepEqual([decided.state, decided.needsYou, decided.error], ["accepted", false, null]);
    assert.equal(r.calls.length, 5);
  } finally { await r.done(); }
});
