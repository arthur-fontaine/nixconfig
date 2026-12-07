import assert from "node:assert/strict";
import { test } from "node:test";
import { plan, orderTodo, CHECKS, type Check, type SchedulerContext } from "../src/scheduler.ts";
import { DEFAULT_SETTINGS, type Card, type Factors, type OrchestratorStatus } from "../src/types.ts";

const HOUR = 3600_000;
const NOW = 1_800_000_000_000;
let n = 0;
const needs = (o: Partial<Factors> = {}): Factors => ({ ramGB: 0, exclusive: [], after: [], when: [], notes: "", ...o });
const card = (o: Partial<Card> = {}): Card => ({
  id: `k${++n}`, title: "t", prompt: "p", project: "repo-a", priority: 1, launch: "orchestrator",
  factors: needs(),
  column: "todo", createdAt: NOW - HOUR, updatedAt: NOW - HOUR, movedAt: NOW - HOUR,
  startedAt: null, orchestrator: null, thread: null, line: null, claims: [], workers: [], needsYou: false,
  review: null, requirements: [], waiting: [], error: null, attachments: [], ...o,
});
const thread = (o: Partial<Card> = {}) => card({ launch: "thread", ...o });
const ctx = (cards: Card[], o: Partial<SchedulerContext> = {}, status: Record<string, OrchestratorStatus> = {}): SchedulerContext => ({
  now: NOW, settings: { ...DEFAULT_SETTINGS }, cards, freeRamGB: 32,
  orchestratorStatus: (p) => status[p] ?? "missing", ...o,
});
const ids = (cs: Card[]) => cs.map((c) => c.id);

test("To-do is ordered by priority, then age", () => {
  const a = card({ priority: 1, createdAt: NOW - 3 * HOUR });
  const b = card({ priority: 3, createdAt: NOW - HOUR });
  const c = card({ priority: 1, createdAt: NOW - 5 * HOUR });
  const d = card({ priority: 3, createdAt: NOW - 2 * HOUR, column: "backlog" });
  assert.deepEqual(ids(orderTodo([a, b, c, d])), [b.id, c.id, a.id]);
});

test("no limit on how many run: every To-do whose requirements are met starts (A10)", () => {
  const running = [1, 2, 3, 4, 5].map((i) => thread({ column: "in_progress", startedAt: NOW - i }));
  const todo = [thread({ priority: 0 }), thread({ priority: 3 }), thread({ project: null })];
  const r = plan(ctx([...running, ...todo]));
  assert.deepEqual(ids(r.start).sort(), ids(todo).sort());
  assert.equal(r.waiting.size, 0);
  assert.ok(!CHECKS.some((c) => /in-progress|slot/.test(c.kind)));
  assert.equal("maxInProgress" in DEFAULT_SETTINGS, false);
});

test("the Backlog never starts on its own, whatever its requirements say", () => {
  const idea = thread({ column: "backlog" });
  const r = plan(ctx([idea]));
  assert.deepEqual(r.start, []);
  assert.equal(r.requirements.has(idea.id), false, "a Backlog card isn't even checked");
});

test("each To-do card gets its requirements, met or not, with why", () => {
  const other = thread({ id: "k900", column: "review" });
  const c = thread({ factors: needs({ ramGB: 8, exclusive: ["docker"], after: ["k900"] }) });
  const r = plan(ctx([other, c], { freeRamGB: 6 }));
  assert.deepEqual(r.requirements.get(c.id), [
    { kind: "ram", what: "12 GB free", state: "unmet", reason: "RAM: 6 GB free, needs 12 GB", at: null },
    { kind: "exclusive", what: "docker", state: "met", reason: null, at: null },
    { kind: "after", what: "k900", state: "unmet", reason: "after k900: it is review", at: null },
  ]);
  assert.deepEqual(r.waiting.get(c.id), ["RAM: 6 GB free, needs 12 GB", "after k900: it is review"]);
});

test("after: starts once the other card is done; an unknown card holds it back", () => {
  const first = thread({ id: "k901", column: "done" });
  const a = thread({ factors: needs({ after: ["k901"] }) });
  const b = thread({ factors: needs({ after: ["k999"] }) });
  const r = plan(ctx([first, a, b]));
  assert.deepEqual(ids(r.start), [a.id]);
  assert.deepEqual(r.waiting.get(b.id), ["after k999: no such card"]);
});

test("a condition in words holds its card until the judge says it is met", () => {
  const when = "when the CI of the monorepo is green";
  const unchecked = thread({ factors: needs({ when: [when] }) });
  const judging = thread({ factors: needs({ when: [when] }), requirements: [{ kind: "judged", what: when, state: "judging", reason: null, at: null }] });
  const unmet = thread({ factors: needs({ when: [when] }), requirements: [{ kind: "judged", what: when, state: "unmet", reason: "the pipeline is red", at: NOW }] });
  const met = thread({ factors: needs({ when: [when] }), requirements: [{ kind: "judged", what: when, state: "met", reason: "green since 9:00", at: NOW }] });
  const r = plan(ctx([unchecked, judging, unmet, met]));
  assert.deepEqual(ids(r.start), [met.id]);
  assert.deepEqual(r.waiting.get(unchecked.id), [`not judged yet: ${when}`]);
  assert.deepEqual(r.waiting.get(judging.id), [`judging: ${when}`]);
  assert.deepEqual(r.waiting.get(unmet.id), [`${when}: the pipeline is red`]);
  assert.deepEqual(r.requirements.get(met.id)!.at(-1), { kind: "judged", what: when, state: "met", reason: "green since 9:00", at: NOW });
});

test("cards still sent to orchestrators: one at a time per project, and not to a busy one (until E19)", () => {
  const running = card({ project: "a", column: "in_progress", startedAt: NOW });
  const next = card({ project: "a" });
  const other = card({ project: "b", createdAt: NOW });
  const r = plan(ctx([running, next, other]));
  assert.deepEqual(ids(r.start), [other.id]);
  assert.match(r.waiting.get(next.id)!.join(), /orchestrator busy with/);
  const [x, y, z] = [card({ project: "x" }), card({ project: "y" }), card({ project: "z" })];
  const s = plan(ctx([x, y, z], {}, { x: "working", y: "blocked", z: "idle" }));
  assert.deepEqual(ids(s.start), [z.id]);
  const [p, q] = [card({ project: "p", priority: 2 }), card({ project: "p", priority: 1 })];
  assert.deepEqual(ids(plan(ctx([p, q])).start), [p.id]);
});

test("a running thread doesn't keep its project's orchestrator busy, nor waits for it", () => {
  const t = thread({ project: "a", column: "in_progress", startedAt: NOW });
  const o = card({ project: "a" });
  const t2 = thread({ project: "b" });
  assert.deepEqual(ids(plan(ctx([t, o, t2], {}, { b: "working" })).start).sort(), [o.id, t2.id].sort());
});

test("an orchestrator card without a project waits for one; a thread doesn't", () => {
  const a = card({ project: null });
  const b = thread({ project: null });
  const r = plan(ctx([a, b]));
  assert.deepEqual(r.waiting.get(a.id), ["no project picked"]);
  assert.deepEqual(ids(r.start), [b.id]);
});

test("free RAM must stay above the threshold plus what the card needs, counted across the pass", () => {
  const light = thread({ factors: needs() });
  const heavy = thread({ priority: 3, factors: needs({ ramGB: 8 }) });
  const r = plan(ctx([light, heavy], { freeRamGB: 10 })); // threshold 4 by default
  assert.deepEqual(ids(r.start), [light.id]);
  assert.match(r.waiting.get(heavy.id)!.join(), /RAM/);
  // Without slots this is the guard against many starting at once.
  const x = thread({ factors: needs({ ramGB: 3 }) });
  const y = thread({ factors: needs({ ramGB: 3 }) });
  assert.deepEqual(ids(plan(ctx([x, y], { freeRamGB: 8 })).start), [x.id]);
  // RAM that can't be read never blocks.
  assert.deepEqual(ids(plan(ctx([heavy], { freeRamGB: null })).start), [heavy.id]);
});

test("cards needing the same exclusive resource never run together, even when both start in one pass", () => {
  const sim = needs({ exclusive: ["ios-simulator"] });
  const running = thread({ column: "in_progress", startedAt: NOW, factors: sim });
  const wants = thread({ factors: sim });
  const free = thread({ createdAt: NOW });
  const r = plan(ctx([running, wants, free]));
  assert.deepEqual(ids(r.start), [free.id]);
  assert.match(r.waiting.get(wants.id)!.join(), /ios-simulator held by/);
  const a = thread({ priority: 2, factors: sim }), b = thread({ priority: 1, factors: sim });
  const s = plan(ctx([a, b]));
  assert.deepEqual(ids(s.start), [a.id]);
  assert.deepEqual(s.waiting.get(b.id), [`ios-simulator held by ${a.id}`]);
});

test("no requirement is about tokens: nothing predicts them", () => {
  assert.deepEqual(CHECKS.map((c) => c.kind), ["project", "orchestrator", "ram", "exclusive", "after"]);
});

test("checks are a list: more can be added", () => {
  const veto: Check = { kind: "after", check: (c) => (c.title === "no" ? [{ what: "a weekday", unmet: "not today" }] : []) };
  const a = thread({ title: "no" }), b = thread();
  const r = plan(ctx([a, b]), [...CHECKS, veto]);
  assert.deepEqual(ids(r.start), [b.id]);
  assert.deepEqual(r.waiting.get(a.id), ["not today"]);
});
