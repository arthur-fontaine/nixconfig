import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kanban } from "../src/kanban.ts";
import { Store } from "../src/store.ts";
import { projectOf } from "../src/projects.ts";
import { threadArgv, threadBrief, threadFolder, threadSlug, type ThreadHost } from "../src/thread.ts";
import { plan } from "../src/scheduler.ts";
import { DEFAULT_SETTINGS, type Card } from "../src/types.ts";

function withDir(fn: (dir: string) => void | Promise<void>) {
  return async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "kanban-thread-")));
    try { await fn(dir); } finally {
      await new Promise((r) => setTimeout(r, 50));
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
function repo(dir: string, name = "app") {
  const root = join(dir, name);
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, "commit", "-q", "--allow-empty", "-m", "first");
  return root;
}

const card = (o: Partial<Card> = {}): Card => ({
  id: "k7", title: "Fix the login button", prompt: "It does nothing on Safari.", project: null, priority: 2, launch: "thread",
  factors: null, column: "todo", createdAt: 0, updatedAt: 0, movedAt: 0, startedAt: null,
  orchestrator: null, thread: null, review: null, waiting: [], error: null, attachments: [], ...o,
});

test("a thread's slug is its title, made unique with the card id", () => {
  assert.equal(threadSlug(card(), new Set()), "fix-the-login-button");
  assert.equal(threadSlug(card(), new Set(["fix-the-login-button"])), "fix-the-login-button-k7");
  const long = card({ title: "a very long title that goes well past the thirty two characters" });
  const s = threadSlug(long, new Set([threadSlug(long, new Set())]));
  assert.ok(s.length <= 32 && s.endsWith("-k7"), s);
});

test("a thread runs pi --name <slug> --role thread --approve, its brief as the first message", () => {
  const brief = threadBrief(card(), "herdr-kanban --url http://127.0.0.1:1");
  // --approve: a new worktree's project files are trusted, else Pi waits on "Trust project folder?".
  assert.deepEqual(threadArgv("fix", brief), ["pi", "--name", "fix", "--role", "thread", "--approve", brief]);
  assert.deepEqual(threadArgv("fix", "b", ["node", "fake-pi.mjs"]), ["node", "fake-pi.mjs", "--name", "fix", "--role", "thread", "--approve", "b"]);
  assert.deepEqual(threadArgv("fix", "b", ["pi"], "s-1"), ["pi", "--name", "fix", "--role", "thread", "--session-id", "s-1", "--approve", "b"]);
  assert.match(brief, /^Card k7 \(high priority\): Fix the login button/);
  assert.match(brief, /It does nothing on Safari\./);
  assert.match(brief, /herdr-kanban --url http:\/\/127\.0\.0\.1:1 status k7 "<one sentence>"/);
  assert.match(brief, /herdr-kanban --url http:\/\/127\.0\.0\.1:1 review k7 "<summary>"/);
});

test("without a project, a thread lives in ~/.herdr/threads/<slug>", withDir(async (dir) => {
  const r = await threadFolder(null, "fix", dir);
  assert.deepEqual(r, { folder: join(dir, ".herdr/threads/fix"), branch: null });
  assert.ok(existsSync(r.folder));
}));

test("in a project, a thread gets a worktree on its own branch, reused when it is there", withDir(async (dir) => {
  const root = repo(dir);
  const project = projectOf(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const home = join(dir, "home");
  const r = await threadFolder(project, "fix", home);
  assert.deepEqual({ folder: r.folder, branch: r.branch }, { folder: join(home, ".herdr/worktrees/app/fix"), branch: "fix" });
  assert.equal(git(r.folder, "branch", "--show-current"), "fix");
  assert.deepEqual(await threadFolder(project, "fix", home), { folder: r.folder, branch: r.branch });
}));

test("a thread's worktree goes where the repo's worktrees already are", withDir(async (dir) => {
  const root = repo(dir);
  git(root, "worktree", "add", "-q", "-b", "wt-a", join(dir, "wt-a"));
  const project = projectOf(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const r = await threadFolder(project, "fix", join(dir, "home"));
  assert.equal(r.folder, join(dir, "fix"));
  writeFileSync(join(dir, "taken"), "");
  await assert.rejects(threadFolder(project, "taken", join(dir, "home")), /isn't a worktree/);
}));

function fakeHost(fail = false) {
  const opened: { slug: string; folder: string; argv: string[] }[] = [];
  const host: ThreadHost = {
    async open(slug, folder, argv) {
      if (fail) throw new Error("no window");
      opened.push({ slug, folder, argv });
      return { terminal: `t${opened.length}`, space: "sp1" };
    },
    async terminals() { return []; },
    async kill() {},
    async running() { return false; },
    async focus() {},
  };
  return { host, opened };
}

function kanban(dir: string, host: ThreadHost) {
  return new Kanban({
    dir: join(dir, "state"), log: () => {}, ram: async () => 64, threads: host, home: join(dir, "home"), cli: "hk",
    herdr: { ls: async () => null, send: async () => { throw new Error("no orchestrator"); }, start: async () => { throw new Error("no orchestrator"); } },
  });
}

test("a thread card started by hand opens its thread, not an orchestrator", withDir(async (dir) => {
  const { host, opened } = fakeHost();
  const k = kanban(dir, host);
  const c = k.create({ title: "Fix the login", launch: "thread" });
  k.move(c.id, "in_progress");
  for (let i = 0; i < 50 && !k.store.get(c.id)!.thread; i++) await new Promise((r) => setTimeout(r, 20));
  const after = k.store.get(c.id)!;
  assert.equal(after.column, "in_progress");
  assert.equal(after.orchestrator, null);
  const { session, ...ref } = after.thread!;
  assert.deepEqual(ref, { slug: "fix-the-login", folder: join(dir, "home/.herdr/threads/fix-the-login"), branch: null, terminal: "t1", space: "sp1" });
  assert.match(String(session), /^[0-9a-f-]{36}$/, "its Pi session id is recorded, to resume it");
  assert.deepEqual(opened[0].argv.slice(0, 7), ["pi", "--name", "fix-the-login", "--role", "thread", "--session-id", session]);
  assert.equal(opened[0].argv[7], "--approve");
  assert.match(opened[0].argv[8], /hk review k1 "<summary>"/);
  await k.store.flush();
}));

test("the scheduler starts a To-do thread without a project, whatever the orchestrators do", withDir(async (dir) => {
  const { host, opened } = fakeHost();
  const k = kanban(dir, host);
  k.store.setProjects([{ key: "p", name: "app", root: "/nowhere" }]);
  // An orchestrator card running in project p keeps p's orchestrator busy for orchestrator cards only.
  const busy = k.store.create({ title: "busy", project: "p" });
  k.store.patch(busy.id, { column: "in_progress", startedAt: 1 });
  const a = k.create({ title: "No project", launch: "thread", column: "todo" });
  await k.settled();
  assert.equal(k.store.get(a.id)!.column, "in_progress");
  assert.equal(opened.length, 1);
  await k.store.flush();
}));

test("a running thread doesn't keep its project's orchestrator busy", () => {
  const thread = card({ id: "k1", project: "p", column: "in_progress", startedAt: 1 });
  const orch = card({ id: "k2", project: "p", launch: "orchestrator" });
  const { start } = plan({ now: 2, settings: { ...DEFAULT_SETTINGS }, cards: [thread, orch], freeRamGB: 64, orchestratorStatus: () => "idle" });
  assert.deepEqual(start.map((c) => c.id), ["k2"]);
});

test("an old Review card an orchestrator did, sent back, starts again as a thread and drops its stale ref (E19)", withDir(async (dir) => {
  const { host, opened } = fakeHost();
  const ref = { terminal: "t106", name: "nixconfig", space: "sp-old" };
  mkdirSync(join(dir, "state"), { recursive: true });
  writeFileSync(join(dir, "state/state.json"), JSON.stringify({ next: 12, settings: {}, projects: [], clients: [], cards: [{
    id: "k11", title: "Edit the factors", prompt: "p", project: null, priority: 1, column: "review", factors: null,
    createdAt: 0, updatedAt: 0, movedAt: 0, startedAt: 1, orchestrator: ref, review: "Done, check it", waiting: [], error: null, attachments: [],
  }] }));
  const k = kanban(dir, host);
  assert.equal(k.store.get("k11")!.launch, "thread");
  k.move("k11", "todo");
  await k.tick();
  await k.settled();
  const c = k.store.get("k11")!;
  assert.equal(c.column, "in_progress");
  assert.equal(c.error, null);
  assert.equal(c.orchestrator, null, "the old orchestrator's terminal isn't shown nor focused any more");
  assert.equal(c.thread!.terminal, "t1");
  assert.deepEqual(opened.map((o) => o.slug), ["edit-the-factors"]);
  k.store.review("k11", "again");
  k.move("k11", "done");
  assert.equal(k.store.get("k11")!.column, "done");
  await k.settled();
  await k.store.flush();
}));

test("a thread that can't open goes back to To-do with why", withDir(async (dir) => {
  const { host } = fakeHost(true);
  const k = kanban(dir, host);
  const c = k.create({ title: "x", launch: "thread" });
  k.move(c.id, "in_progress");
  for (let i = 0; i < 50 && !k.store.get(c.id)!.error; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(k.store.get(c.id)!.column, "todo");
  assert.equal(k.store.get(c.id)!.error, "no window");
  await k.store.flush();
}));

test("a new card is a thread; orchestrator can't be asked for any more (E19)", withDir(async (dir) => {
  const s = new Store(dir);
  const c = s.create({ title: "new" });
  assert.equal(c.launch, "thread");
  assert.throws(() => s.create({ title: "x", launch: "orchestrator" }), /launch orchestrator is gone/);
  assert.throws(() => s.update(c.id, { launch: "orchestrator" }), /launch orchestrator is gone/);
  assert.throws(() => s.update(c.id, { launch: "subagent" as any }), /launch is orchestrator or thread/);
  assert.equal(s.update(c.id, { launch: "thread" }).launch, "thread");
  await s.flush();
}));

test("cards saved before launch existed load as threads, but one an orchestrator has now keeps it until its review (E19)", withDir(async (dir) => {
  const ref = { terminal: "t106", name: "nixconfig", space: "sp1" };
  const old = (id: string, column: string, orchestrator: unknown) => ({ id, title: id, prompt: "", project: null, priority: 1, column, factors: null,
    createdAt: 0, updatedAt: 0, movedAt: 0, startedAt: orchestrator ? 1 : null, orchestrator, review: column === "review" ? "done" : null, waiting: [], error: null, attachments: [] });
  writeFileSync(join(dir, "state.json"), JSON.stringify({ next: 6, settings: {}, projects: [], clients: [], cards: [
    old("k1", "backlog", null), old("k2", "backlog", ref), old("k3", "in_progress", ref), old("k4", "review", ref), old("k5", "done", ref),
  ] }));
  const s = new Store(dir);
  assert.deepEqual(s.cards().map((c) => [c.id, c.launch]), [["k1", "thread"], ["k2", "thread"], ["k3", "orchestrator"], ["k4", "thread"], ["k5", "thread"]]);
  // Their refs stay readable; the orchestrator's card is saved as such, until it leaves In progress.
  assert.deepEqual(s.get("k4")!.orchestrator, ref);
  await s.flush();
  assert.equal(new Store(dir).get("k3")!.launch, "orchestrator");
  s.move("k3", "done");
  assert.equal(s.get("k3")!.launch, "thread");
  await s.flush();
}));

test("a card an orchestrator has keeps it until its review; sent back, it starts as a thread (E19)", withDir(async (dir) => {
  const { host, opened } = fakeHost();
  const ref = { terminal: "t106", name: "nixconfig", space: "sp-old" };
  mkdirSync(join(dir, "state"), { recursive: true });
  writeFileSync(join(dir, "state/state.json"), JSON.stringify({ next: 4, settings: {}, projects: [], clients: [], cards: [{
    id: "k3", title: "Orchestrated", prompt: "p", project: null, priority: 1, column: "in_progress", factors: null,
    createdAt: 0, updatedAt: 0, movedAt: 0, startedAt: 1, orchestrator: ref, review: null, waiting: [], error: null, attachments: [],
  }] }));
  const k = kanban(dir, host);
  assert.equal(k.store.get("k3")!.launch, "orchestrator");
  await k.tick();
  assert.equal(k.store.get("k3")!.column, "in_progress", "an orchestrator's card isn't started again");
  assert.equal(opened.length, 0);
  await k.review("k3", "done by the orchestrator");
  assert.equal(k.store.get("k3")!.launch, "thread");
  assert.deepEqual(k.store.get("k3")!.orchestrator, ref, "its ref is still shown in Review");
  k.move("k3", "todo");
  await k.tick();
  await k.settled();
  const c = k.store.get("k3")!;
  assert.equal(c.column, "in_progress");
  assert.equal(c.error, null, "no orchestrator was asked (the stand-in Herdr throws)");
  assert.equal(c.orchestrator, null);
  assert.deepEqual(opened.map((o) => o.slug), ["orchestrated"]);
  await k.store.flush();
}));
