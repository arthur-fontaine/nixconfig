// E15: the stateless judge. A stand-in executable plays `pi --print` (valid JSON, invalid, too
// slow); the registry's cadence is checked with its own clock and a call counter.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kanban } from "../src/kanban.ts";
import { Store } from "../src/store.ts";
import { judgeArgv, judgePrompt, parseProposalVerdict, parseVerdict, piJudge, piProposalJudge, proposalPrompt, JUDGE_AGAIN_MS, type Judge, type JudgeQuestion, type ProposalQuestion } from "../src/judge.ts";
import type { ThreadHost } from "../src/thread.ts";
import type { Card, Proposal } from "../src/types.ts";

const WHEN = "when the CI of the monorepo is green";
const card = (o: Partial<Card> = {}) => ({ id: "k3", title: "Ship the release", prompt: "Tag and publish.", ...o }) as Card;

test("a verdict is the answer's last {met, reason} object; anything else is none", () => {
  assert.deepEqual(parseVerdict('{"met": true, "reason": "green since 9:00"}'), { met: true, reason: "green since 9:00" });
  assert.deepEqual(parseVerdict('Thinking… {"met": true, "reason": "a"}\nNo: {"met": false, "reason": "  red   now "}'), { met: false, reason: "red now" });
  for (const bad of ["", "yes", '{"met": "yes", "reason": "x"}', '{"met": true}', '{"met": true, "reason": ""}', "{met: true, reason: 'x'}"])
    assert.equal(parseVerdict(bad), null, bad);
});

test("one call: pi --print in the dispatcher's role, a judge-<card> session, Sonnet at low effort, nothing loaded", () => {
  const argv = judgeArgv(["pi"], card(), "P");
  assert.deepEqual(argv, ["pi", "--print", "--role", "dispatcher", "--name", "judge-k3", "--model", "claude-sonnet-5-5", "--thinking", "low",
    "--no-tools", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-mcp", "--", "P"]);
});

test("the prompt carries the condition and the facts, and stays small whatever the task", () => {
  const q: JudgeQuestion = { card: card({ prompt: "x".repeat(50_000) }), condition: WHEN, facts: ["now: Tuesday", "free RAM: 12 GB"] };
  const p = judgePrompt(q);
  assert.ok(p.length <= 6_000, String(p.length));
  assert.ok(p.includes(JSON.stringify(WHEN)) && p.includes("- free RAM: 12 GB") && p.includes('k3 "Ship the release"'));
  assert.match(p, /\{"met": true or false, "reason": "<one sentence>"\}$/);
  const huge = judgePrompt({ ...q, facts: Array(400).fill("in progress: something long enough to matter") });
  assert.ok(huge.length <= 6_000 && /"reason": "<one sentence>"\}$/.test(huge));
});

// A stand-in for pi: prints what $JUDGE_OUT says, or sleeps, and records its argv.
function standIn(dir: string, script: string) {
  const file = join(dir, "fake-pi.mjs");
  writeFileSync(file, `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(dir, "argv.json"))}, JSON.stringify(process.argv.slice(2)));
${script}`);
  return [process.execPath, file];
}

test("the real judge runs its command in its folder and reads the verdict; bad JSON, a failure or a timeout throw", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kanban-judge-"));
  try {
    const q: JudgeQuestion = { card: card(), condition: WHEN, facts: ["now: Tuesday"] };
    const good = piJudge({ pi: standIn(dir, `console.log('{"met": false, "reason": "the pipeline is red"}'); console.log(process.cwd());`), cwd: join(dir, "judge") });
    assert.deepEqual(await good(q), { met: false, reason: "the pipeline is red" });
    const argv = JSON.parse(readFileSync(join(dir, "argv.json"), "utf8"));
    assert.deepEqual(argv.slice(0, 5), ["--print", "--role", "dispatcher", "--name", "judge-k3"]);
    assert.match(argv.at(-1), /when the CI of the monorepo is green/);
    await assert.rejects(piJudge({ pi: standIn(dir, `console.log("I think it's fine");`), cwd: dir })(q), /no JSON verdict/);
    await assert.rejects(piJudge({ pi: standIn(dir, `console.error("429 rate limited"); process.exit(1);`), cwd: dir })(q), /exit 1: 429 rate limited/);
    await assert.rejects(piJudge({ pi: standIn(dir, `setTimeout(() => {}, 10_000);`), cwd: dir, timeoutMs: 300 })(q), /killed/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// A registry whose clock and judge the test holds.
function registry(answers: (q: JudgeQuestion) => Promise<{ met: boolean; reason: string }>, dir = mkdtempSync(join(tmpdir(), "kanban-judge-"))) {
  const clock = { now: 1_800_000_000_000 };
  const calls: JudgeQuestion[] = [];
  const opened: string[] = [];
  const host: ThreadHost = {
    async open(slug) { opened.push(slug); return { terminal: `t${opened.length}`, space: null }; },
    async running() { return false; }, async focus() {}, async terminals() { return []; }, async kill() {},
  };
  const judge: Judge = (q) => { calls.push(q); return answers(q); };
  const k = new Kanban({
    dir, log: () => {}, ram: async () => 64, threads: host, home: join(dir, "home"), judge, now: () => clock.now,
    herdr: { ls: async () => null, send: async () => { throw new Error("no"); }, start: async () => { throw new Error("no"); } },
  });
  const todo = (title = "Ship it", when = [WHEN], column: "todo" | "backlog" = "todo") => {
    const c = k.create({ title, launch: "thread" });
    k.update(c.id, { factors: { when } });
    if (column === "todo") k.move(c.id, "todo");
    return c.id;
  };
  const passes = async (n: number) => { for (let i = 0; i < n; i++) { await k.tick(); await k.settled(); } };
  return { k, clock, calls, opened, todo, passes, dir, done: async () => { await k.settled(); await k.store.flush(); rmSync(dir, { recursive: true, force: true }); } };
}

test("one call when the card enters To-do, then none for 30 minutes while unmet, then one more", async () => {
  const r = registry(async () => ({ met: false, reason: "the pipeline is red" }));
  try {
    const id = r.todo();
    await r.passes(20);
    assert.equal(r.calls.length, 1, "20 passes, one call");
    const c = r.k.store.get(id)!;
    assert.equal(c.column, "todo");
    assert.deepEqual(c.requirements.at(-1), { kind: "judged", what: WHEN, state: "unmet", reason: "the pipeline is red", at: r.clock.now });
    assert.deepEqual(c.waiting, [`${WHEN}: the pipeline is red`]);
    assert.ok(r.calls[0].facts.some((f) => /^now: /.test(f)) && r.calls[0].facts.some((f) => /^free RAM: 64 GB/.test(f)));
    r.clock.now += JUDGE_AGAIN_MS - 1000;
    await r.passes(5);
    assert.equal(r.calls.length, 1);
    r.clock.now += 2000;
    await r.passes(5);
    assert.equal(r.calls.length, 2, "asked again after 30 minutes");
  } finally { await r.done(); }
});

test("a met condition starts the card", async () => {
  const r = registry(async () => ({ met: true, reason: "green since 9:00" }));
  try {
    const id = r.todo();
    await r.passes(3);
    assert.equal(r.calls.length, 1);
    assert.equal(r.k.store.get(id)!.column, "in_progress");
    assert.deepEqual(r.opened, ["ship-it"]);
  } finally { await r.done(); }
});

test("a judge that fails is an unmet condition, stamped: not asked again at every pass", async () => {
  const r = registry(async () => { throw new Error("exit 1: 429 rate limited"); });
  try {
    const id = r.todo();
    await r.passes(20);
    assert.equal(r.calls.length, 1);
    const req = r.k.store.get(id)!.requirements.at(-1)!;
    assert.equal(req.state, "unmet");
    assert.match(req.reason!, /couldn't answer \(exit 1: 429/);
    assert.equal(req.at, r.clock.now);
  } finally { await r.done(); }
});

test("a Backlog card with a condition in words is never judged", async () => {
  const r = registry(async () => ({ met: true, reason: "x" }));
  try {
    r.todo("Later", [WHEN], "backlog");
    await r.passes(10);
    assert.equal(r.calls.length, 0);
  } finally { await r.done(); }
});

test("one call per condition, one at a time; a card that leaves To-do meanwhile drops the answer", async () => {
  let release!: () => void;
  const r = registry((q) => new Promise((ok) => { release = () => ok({ met: true, reason: `ok ${q.condition}` }); }));
  try {
    const id = r.todo("Two conditions", ["after lunch", "not during a demo"]);
    await r.k.tick();
    assert.equal(r.calls.length, 1);
    assert.deepEqual(r.k.store.get(id)!.requirements.filter((x) => x.kind === "judged").map((x) => x.state), ["judging", "unchecked"]);
    assert.deepEqual(r.k.store.get(id)!.waiting, ["judging: after lunch", "not judged yet: not during a demo"]);
    await r.k.tick();
    assert.equal(r.calls.length, 1, "the second waits for the first");
    r.k.move(id, "backlog");
    release();
    await r.k.settled();
    assert.equal(r.k.store.get(id)!.column, "backlog");
    assert.deepEqual(r.k.store.get(id)!.requirements, []);
    assert.equal(r.calls.length, 1);
  } finally { await r.done(); }
});

test("a judgement cut by a restart is asked again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kanban-judge-"));
  const s = new Store(dir);
  const c = s.create({ title: "x", column: "todo" });
  s.update(c.id, { factors: { when: [WHEN] } });
  s.patch(c.id, { requirements: [{ kind: "judged", what: WHEN, state: "judging", reason: null, at: 5 }] });
  await s.flush();
  const r = registry(async () => ({ met: false, reason: "no" }), dir);
  try {
    assert.equal(r.k.store.get(c.id)!.requirements[0].state, "unchecked");
    await r.passes(1);
    assert.equal(r.calls.length, 1);
  } finally { await r.done(); }
});

test("a start that keeps failing keeps the judge's verdict: one call, not one per retry", async () => {
  const r = registry(async () => ({ met: true, reason: "green" }));
  try {
    (r.k as any).threads.open = async () => { throw new Error("no window"); };
    const id = r.todo();
    for (let i = 0; i < 5; i++) {
      await r.passes(2);
      r.clock.now += 3 * 60_000; // past the 2-minute retry pause
    }
    assert.equal(r.calls.length, 1);
    const c = r.k.store.get(id)!;
    assert.equal(c.column, "todo");
    assert.equal(c.error, "no window");
    assert.equal(c.requirements.find((x) => x.kind === "judged")!.state, "met");
  } finally { await r.done(); }
});

// E17: the same judge decides a thread's proposal, {accept, reason}.
const proposal = (o: Partial<Proposal> = {}) => ({ id: "p2", parent: "k1", title: "Migrate the auth DB", brief: "The users table lacks an index.", project: "web", factors: { ramGB: 4, when: ["after the demo"] }, state: "judging", ...o }) as Proposal;

test("a proposal's verdict is the last {accept, reason} object; a {met} one isn't", () => {
  assert.deepEqual(parseProposalVerdict('x {"accept": false, "reason": " a duplicate of k4 "}'), { accept: false, reason: "a duplicate of k4" });
  for (const bad of ["", '{"met": true, "reason": "x"}', '{"accept": "yes", "reason": "x"}', '{"accept": true}']) assert.equal(parseProposalVerdict(bad), null, bad);
});

test("a proposal's prompt: the proposal, its parent, the open threads, a bounded size", () => {
  const q: ProposalQuestion = {
    proposal: proposal(), project: "web", open: [card({ id: "k4", title: "Index the users table", column: "todo" } as Partial<Card>)],
    parent: card({ id: "k1", title: "Fix the login form", prompt: "The submit button does nothing.", column: "in_progress", line: "reading the form handler" } as Partial<Card>),
  };
  const p = proposalPrompt(q);
  for (const part of ['p2 "Migrate the auth DB"', "The users table lacks an index.", "Project: web. Conditions before it starts: 4 GB of RAM; after the demo.",
    'k1 "Fix the login form" (in progress), doing now: reading the form handler', "The submit button does nothing.", '- k4 "Index the users table" (up next)'])
    assert.ok(p.includes(part), part);
  assert.match(p, /\{"accept": true or false, "reason": "<one sentence>"\}$/);
  const huge = proposalPrompt({ ...q, proposal: proposal({ brief: "b".repeat(50_000) }), open: Array.from({ length: 300 }, (_, i) => card({ id: `k${i}`, title: "t".repeat(120), column: "todo" } as Partial<Card>)) });
  assert.ok(huge.length <= 6_000, String(huge.length));
  assert.match(huge, /"reason": "<one sentence>"\}$/);
  assert.match(proposalPrompt({ ...q, parent: null, open: [] }), /proposes it: k1 \(gone\)[\s\S]*- none/);
});

test("the real proposal judge: a judge-<proposal> session; no decision throws", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kanban-judge-"));
  try {
    const q: ProposalQuestion = { proposal: proposal(), parent: null, project: null, open: [] };
    const good = piProposalJudge({ pi: standIn(dir, `console.log('{"accept": true, "reason": "stands on its own"}');`), cwd: join(dir, "judge") });
    assert.deepEqual(await good(q), { accept: true, reason: "stands on its own" });
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "argv.json"), "utf8")).slice(0, 5), ["--print", "--role", "dispatcher", "--name", "judge-p2"]);
    await assert.rejects(piProposalJudge({ pi: standIn(dir, `console.log('{"met": true, "reason": "x"}');`), cwd: dir })(q), /no JSON verdict/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
