import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kanban } from "../src/kanban.ts";
import { projectOf } from "../src/projects.ts";
import { cardSegment, citedNames, findPriorWork, gatherPrior, noFacts, piSessionDir, priorText, sessionBranches, type PriorFacts } from "../src/prior.ts";
import type { ThreadHost } from "../src/thread.ts";

function withDir(fn: (dir: string) => void | Promise<void>) {
  return async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "kanban-prior-")));
    try { await fn(dir); } finally {
      await new Promise((r) => setTimeout(r, 50));
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
const commit = (cwd: string, m: string) => git(cwd, "commit", "-q", "--allow-empty", "-m", m);

/** A clone with origin/HEAD: main pushed, feat/done merged then deleted, feat/work not merged. */
function project(dir: string) {
  const remote = join(dir, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const root = join(dir, "app");
  execFileSync("git", ["clone", "-q", remote, root], { stdio: "ignore" });
  commit(root, "first");
  git(root, "push", "-q", "origin", "main");
  git(root, "remote", "set-head", "origin", "main");
  git(root, "checkout", "-q", "-b", "feat/done"); commit(root, "the done part");
  git(root, "checkout", "-q", "main"); git(root, "merge", "-q", "--no-ff", "-m", "Merge branch 'feat/done'", "feat/done");
  git(root, "push", "-q", "origin", "main"); git(root, "branch", "-q", "-D", "feat/done");
  git(root, "checkout", "-q", "-b", "feat/work"); commit(root, "work in progress");
  git(root, "checkout", "-q", "main");
  return { root, project: projectOf(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")) };
}

const facts = (o: Partial<PriorFacts> = {}): PriorFacts => ({ ...noFacts(), defaultBranch: "main", origin: "origin/main", main: "/r/main", ...o });
const k27 = {
  id: "k27", title: "Ajouter Fable en advisor dans Pi",
  review: "Pi now gets Fable as Claude Code's server-side advisor; on branch feat/pi-fable-advisor, 3 commits, unpushed, advisor-check passes. Then merge, run ! rebuild and run modules/home/programs/pi/tests/advisor-check; captures in /tmp/k27-shots/.",
};

test("a review's branch that git still has, not merged: the thread starts from it, its old worktree named", () => {
  const w = findPriorWork({ id: "k1", title: "t", review: "Done: branche feat/x, rien n'est mergé." }, facts({
    refs: [{ name: "main", sha: "a".repeat(40), inDefault: true, inOrigin: false }, { name: "feat/x", sha: "b".repeat(40), inDefault: false, inOrigin: false }],
    worktrees: [{ path: "/r", bare: true, branch: null }, { path: "/r/main", bare: false, branch: "main" }, { path: "/r/x", bare: false, branch: "feat/x" }],
  }));
  assert.equal(w.confidence, "sure");
  assert.equal(w.branch, "feat/x");
  assert.equal(w.base, "feat/x");
  assert.equal(w.worktree, "/r/x");
  assert.match(w.evidence.join("\n"), /the review names feat\/x; branch feat\/x is there \(bbbbbbbb\), not merged, checked out in \/r\/x/);
  const text = priorText({ review: "Done: branche feat/x" }, w);
  assert.match(text, /> Done: branche feat\/x/);
  assert.match(text, /on branch feat\/x\. Your worktree starts from it/);
  assert.match(text, /still at \/r\/x/);
});

test("a review's branch merged and deleted since: the work is in origin's default, the usual base", () => {
  const w = findPriorWork({ id: "k11", title: "Edit the factors", review: "La branche feat/kanban-factors contient aussi k9 et k10 (rien n'est mergé)." }, facts({
    merges: [{ sha: "1d27abf8".padEnd(40, "0"), date: 0, subject: "Merge branch 'feat/kanban-factors'", inOrigin: true }],
  }));
  assert.equal(w.confidence, "sure");
  assert.deepEqual(w.merged, { into: "origin/main", sha: "1d27abf8".padEnd(40, "0") });
  assert.equal(w.base, undefined, "origin/main is where threads start already");
  assert.match(w.evidence.join("\n"), /the branch is gone, merged into origin\/main by 1d27abf8 "Merge branch 'feat\/kanban-factors'"/);
  assert.match(priorText({ review: "x" }, w), /\(branch feat\/kanban-factors\) is already in origin\/main, which your worktree's base contains \(1d27abf8\)\. Build on it/);
});

test("work merged in the local default branch only: the thread starts from it, not from origin", () => {
  const w = findPriorWork({ id: "k1", title: "t", review: "on branch feat/y" }, facts({
    refs: [{ name: "feat/y", sha: "c".repeat(40), inDefault: true, inOrigin: false }],
  }));
  assert.equal(w.confidence, "sure");
  assert.equal(w.merged!.into, "main");
  assert.equal(w.base, "main");
  assert.match(priorText({ review: "x" }, w), /the local main \(not in origin yet\), which your worktree starts from/);
});

test("work done on the default branch itself (\"sur main en local\"): in origin when its commits are", () => {
  const review = "Le diff structurel est sur main en local : bouton Structural/Line diff. Rien n'est poussé.";
  const window = [{ sha: "f05c1ab".padEnd(40, "0"), date: 0, subject: "feat(review): structural diffs", inOrigin: true }];
  const w = findPriorWork({ id: "k33", title: "Utiliser un diff par AST", review }, facts({ refs: [{ name: "main", sha: "d".repeat(40), inDefault: true, inOrigin: false }], window }));
  assert.equal(w.confidence, "sure");
  assert.deepEqual(w.merged, { into: "origin/main", sha: window[0].sha });
  assert.equal(w.base, undefined);
  const local = findPriorWork({ id: "k33", title: "x", review }, facts({ window: [{ ...window[0], inOrigin: false }] }));
  assert.equal(local.base, "main", "not pushed: the local main holds it");
  const tipOnly = findPriorWork({ id: "k33", title: "x", review }, facts({ refs: [{ name: "main", sha: "d".repeat(40), inDefault: true, inOrigin: true }] }));
  assert.deepEqual(tipOnly.merged, { into: "origin/main", sha: "d".repeat(40) });
  assert.match(tipOnly.evidence.join("\n"), /the review names main: the default branch; no commit on it is dated in the card's time \(rebased or signed since\?\), and its tip dddddddd is in origin\/main/);
  assert.equal(findPriorWork({ id: "k1", title: "x", review: "the main thing is done" }, facts()).confidence, "none", "\"main\" alone is no branch");
  for (const r of ["branch feat/gone, not merged into main yet", "On branch feat/gone; then merge into main.", "branche feat/gone, pas encore mergée dans main"]) {
    const w = findPriorWork({ id: "k1", title: "x", review: r }, facts({ refs: [{ name: "main", sha: "d".repeat(40), inDefault: true, inOrigin: true }] }));
    assert.equal(w.confidence, "maybe", r);
    assert.equal(w.merged, undefined, r);
    assert.match(w.leads.join("\n"), /main: the review names it too, but beside a branch that is gone/, r);
  }
});

test("no proof, no branch: a gone branch, paths and a look-alike worktree are leads at most (k27's shape)", () => {
  const w = findPriorWork(k27, facts({
    refs: [{ name: "pi-advisor-prompt", sha: "e".repeat(40), inDefault: false, inOrigin: false }],
    worktrees: [{ path: "/r/pi-advisor-prompt", bare: false, branch: "pi-advisor-prompt" }],
    window: [{ sha: "ab6f8a39".padEnd(40, "0"), date: 0, subject: "feat(pi): Fable as Claude Code's server-side advisor", inOrigin: true }],
  }));
  assert.equal(w.confidence, "maybe");
  assert.equal(w.branch, undefined);
  assert.equal(w.base, undefined);
  const leads = w.leads.join("\n");
  assert.match(leads, /feat\/pi-fable-advisor: the review names it, but no branch, worktree or merge of it is left/);
  assert.match(leads, /1 commit\(s\) on main between the card's start and its review \(ab6f8a39 feat\(pi\): Fable/);
  assert.doesNotMatch(leads, /pi-advisor-prompt|modules\/home|k27-shots/);
  const text = priorText(k27, w);
  assert.match(text, /A previous work may exist, but its branch wasn't found for sure: look for it before you redo anything\./);
  assert.match(text, /- feat\/pi-fable-advisor: the review names it/);
});

test("nothing at all: confidence none, and the evidence says what was tried", () => {
  const w = findPriorWork({ id: "k1", title: "x", review: "Done." }, { ...noFacts(), errors: ["git worktree list in /r: no repo"] });
  assert.equal(w.confidence, "none");
  assert.deepEqual(w.leads, []);
  assert.match(w.evidence.join("\n"), /couldn't read git worktree list in \/r: no repo/);
  assert.match(w.evidence.join("\n"), /the review names no branch or worktree/);
  assert.match(priorText({ review: "Done." }, w), /No lead was found \(.*\)\. Look in git log --all/);
});

test("a review's words: branch after its cue, known names after on/sur, never a path", () => {
  const known = new Set(["main", "review-mechanics"]);
  assert.deepEqual(citedNames("branch feat/a, then on main; see /tmp/x/feat/b and modules/home/pi; review-mechanics too", known), ["feat/a", "main", "review-mechanics"]);
  assert.deepEqual(citedNames("on the main screen, in /Users/me/feat/c", known), []);
});

test("a session's part about a card ends at its review or the next card; the branches it made", () => {
  const text = "x Kanban card k3 (normal): A\n git worktree add -b feat/a ../a origin/main\n herdr-kanban review k3 \"done\" y Kanban card k4: B git checkout -b feat/b";
  const seg = cardSegment("k3", text);
  assert.ok(seg.startsWith("Kanban card k3"));
  assert.ok(!seg.includes("k4"));
  assert.deepEqual(sessionBranches(seg), ["feat/a"]);
  assert.deepEqual(sessionBranches("git worktree add ../b -b feat/b origin/main; git switch -c fix/c."), ["feat/b", "fix/c"]);
  assert.equal(cardSegment("k30", text), "");
  // In JSONL, as the dispatch text has it: its own review command is a placeholder, not the review.
  const filler = `{"text":"${"work ".repeat(1000)}"}`;
  const jsonl = String.raw`{"text":"Kanban card k27 (normal): A\n…run once:\nherdr-kanban review k27 \"<two sentences>\""}` +
    `\n${filler}\n` + String.raw`{"cmd":"git worktree add -b feat/pi-fable-advisor ../pi-fable-advisor origin/main"}
{"cmd":"herdr-kanban review k27 \"Pi now gets Fable\""}` + `\n${filler}\n{"cmd":"git checkout -b feat/later"}`;
  const k27seg = cardSegment("k27", jsonl);
  assert.deepEqual(sessionBranches(k27seg), ["feat/pi-fable-advisor"], "up to its review, not its placeholder; nothing after");
});

test("gatherPrior reads the repo: branches, merges into origin, its worktrees; a session made the branch", withDir(async (dir) => {
  const start = Date.now() - 60_000;
  const { root, project: p } = project(dir);
  const reviewed = { at: Date.now() + 60_000, startedAt: start };
  const f = await gatherPrior({ id: "k5", reviewed, startedAt: null }, p, { home: join(dir, "home") });
  assert.deepEqual(f.errors, []);
  assert.equal(f.defaultBranch, "main");
  assert.equal(f.origin, "origin/main");
  assert.ok(f.refs.find((r) => r.name === "feat/work" && !r.inDefault && !r.inOrigin));
  assert.ok(f.merges.find((m) => m.subject === "Merge branch 'feat/done'" && m.inOrigin));
  assert.ok(f.worktrees.find((t) => t.path === root && t.branch === "main"));
  assert.equal(findPriorWork({ id: "k5", title: "x", review: "on branch feat/done" }, f).merged?.into, "origin/main");
  // Authored in the card's time, committed after its review (signed or rebased since): in its window.
  execFileSync("git", ["-C", root, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "signed later"],
    { env: { ...process.env, GIT_AUTHOR_DATE: new Date(start + 5000).toISOString(), GIT_COMMITTER_DATE: new Date(reviewed.at + 3_600_000).toISOString() } });
  const later = await gatherPrior({ id: "k5", reviewed, startedAt: null }, p, { home: join(dir, "home") });
  assert.ok(later.window.some((c) => c.subject === "signed later"), JSON.stringify(later.window));

  // The review says nothing; the orchestrator's session made the branch for the card.
  const sessions = join(dir, "home/.pi/agent/sessions", piSessionDir(p.root));
  mkdirSync(sessions, { recursive: true });
  const name = new Date(start + 1000).toISOString().replace(/[:.]/g, "-").replace(/-(\d{3})Z$/, "-$1Z");
  writeFileSync(join(sessions, `${name}_s1.jsonl`), `{"type":"session","cwd":"${p.root}"}\n{"text":"Kanban card k5 (normal): x"}\n{"cmd":"git worktree add -b feat/work ../work origin/main"}\n{"cmd":"herdr-kanban review k5 \\"done\\""}\n`);
  const g = await gatherPrior({ id: "k5", reviewed, startedAt: null }, p, { home: join(dir, "home") });
  assert.equal(g.sessions.length, 1);
  const w = findPriorWork({ id: "k5", title: "x", review: "Done." }, g);
  assert.equal(w.confidence, "sure");
  assert.equal(w.base, "feat/work");
  assert.match(w.evidence.join("\n"), /the session .*_s1\.jsonl made branch feat\/work for k5/);
}));

function host(failFirst: boolean) {
  const opened: { slug: string; folder: string; argv: string[] }[] = [];
  let tries = 0;
  const h: ThreadHost = {
    async open(slug, folder, argv) {
      if (failFirst && tries++ === 0) throw new Error("no window");
      opened.push({ slug, folder, argv });
      return { terminal: `t${opened.length}`, space: "sp1" };
    },
    async terminals() { return []; }, async kill() {}, async running() { return false; }, async focus() {},
  };
  return { h, opened };
}

test("Send back of an old orchestrator's card (A24): a failed start and a restart keep its review; its thread starts from the found branch, told so", withDir(async (dir) => {
  const { project: p } = project(dir);
  const now = Date.now();
  mkdirSync(join(dir, "state"), { recursive: true });
  writeFileSync(join(dir, "state/state.json"), JSON.stringify({ next: 12, settings: { minFreeRamGB: 0 }, projects: [p], clients: [], cards: [{
    id: "k11", title: "Edit the factors", prompt: "Let me edit them.", project: p.key, priority: 1, column: "review", factors: null,
    createdAt: 0, updatedAt: 0, movedAt: now + 60_000, startedAt: now - 60_000, orchestrator: { terminal: "t106", name: "app", space: "sp-old" },
    review: "Factors are editable; branch feat/work, nothing merged. Check it after merge.", waiting: [], error: null, attachments: [],
  }] }));
  const logs: string[] = [];
  const opts = (h: ThreadHost) => ({ dir: join(dir, "state"), log: (m: string) => logs.push(m), ram: async () => 64, threads: h, home: join(dir, "home"), cli: "hk",
    herdr: { ls: async () => null, send: async () => { throw new Error("no orchestrator"); }, start: async () => { throw new Error("no orchestrator"); } } });
  const first = host(true);
  const k = new Kanban(opts(first.h));
  assert.deepEqual(k.store.get("k11")!.reviewed, { at: now + 60_000, startedAt: now - 60_000 }, "an old Review card's last move was its review");
  k.move("k11", "in_progress");
  for (let i = 0; i < 100 && !k.store.get("k11")!.error; i++) await new Promise((r) => setTimeout(r, 20));
  let c = k.store.get("k11")!;
  assert.equal(c.column, "todo");
  assert.equal(c.error, "no window");
  assert.match(c.review!, /branch feat\/work/, "a failed start keeps the review");
  assert.ok(c.orchestrator, "and the card is still the old orchestrator's");
  await k.settled();
  await k.store.flush();

  // The daemon restarts before the next start.
  const second = host(false);
  const k2 = new Kanban(opts(second.h));
  k2.move("k11", "in_progress");
  for (let i = 0; i < 100 && !k2.store.get("k11")!.thread; i++) await new Promise((r) => setTimeout(r, 20));
  c = k2.store.get("k11")!;
  assert.equal(c.error, null);
  assert.equal(c.review, null, "a thread that started clears it");
  assert.equal(c.orchestrator, null);
  const [o] = second.opened;
  const brief = o.argv.at(-1)!;
  assert.match(brief, /^Card k11 /);
  assert.match(brief, /> Factors are editable; branch feat\/work, nothing merged\./);
  assert.match(brief, /That work is on branch feat\/work\. Your worktree starts from it, on a branch of your own: continue that work, don't redo it\./);
  assert.match(brief, /hk review k11 "<summary>"/);
  assert.equal(git(o.folder, "branch", "--show-current"), "edit-the-factors");
  assert.equal(git(o.folder, "log", "-1", "--format=%s"), "work in progress", "the worktree starts from feat/work");
  assert.ok(logs.some((l) => /k11: previous work on feat\/work, sure: the review names feat\/work/.test(l)), logs.join("\n"));
  await k2.settled();
  await k2.store.flush();
}));

test("a thread card that isn't an old orchestrator's gets no such lookup", withDir(async (dir) => {
  const { h, opened } = host(false);
  let asked = 0;
  const k = new Kanban({ dir: join(dir, "state"), log: () => {}, ram: async () => 64, threads: h, home: join(dir, "home"), cli: "hk",
    priorFacts: async () => { asked++; return noFacts(); },
    herdr: { ls: async () => null, send: async () => { throw new Error("x"); }, start: async () => { throw new Error("x"); } } });
  const c = k.create({ title: "Plain", launch: "thread" });
  k.move(c.id, "in_progress");
  for (let i = 0; i < 100 && !k.store.get(c.id)!.thread; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(asked, 0);
  assert.doesNotMatch(opened[0].argv.at(-1)!, /done once already/);
  await k.settled();
  await k.store.flush();
}));
