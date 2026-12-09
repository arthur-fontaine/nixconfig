// A26: a thread's worktree starts from the more advanced of the local default branch and
// origin's, after a bounded fetch. Small repos under the OS's tmp dir, with a local remote.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectOf } from "../src/projects.ts";
import { startThread, threadBase, threadFolder, type ThreadHost } from "../src/thread.ts";
import type { Card } from "../src/types.ts";

function withDir(fn: (dir: string) => Promise<void>) {
  return async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "kanban-base-")));
    try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
const commit = (repo: string, m: string) => { git(repo, "commit", "-q", "--allow-empty", "-m", m); return git(repo, "rev-parse", "HEAD"); };

/** origin.git (bare, one commit), the clone a thread starts in, and a peer that pushes to origin. */
function clones(dir: string) {
  const seed = join(dir, "seed");
  execFileSync("git", ["init", "-q", "-b", "main", seed]);
  commit(seed, "first");
  execFileSync("git", ["clone", "-q", "--bare", seed, join(dir, "origin.git")]);
  const work = join(dir, "work"), peer = join(dir, "peer");
  execFileSync("git", ["clone", "-q", join(dir, "origin.git"), work]);
  execFileSync("git", ["clone", "-q", join(dir, "origin.git"), peer]);
  const pushed = (m: string) => { const sha = commit(peer, m); git(peer, "push", "-q", "origin", "main"); return sha; };
  const project = projectOf(git(work, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  return { work, peer, pushed, project, home: join(dir, "home") };
}

const head = (folder: string) => git(folder, "rev-parse", "HEAD");

test("threadBase: local when it contains origin, origin when local is behind, equal or diverged, local without a remote", () => {
  const f = { local: "main", origin: "origin/main" };
  assert.equal(threadBase({ ...f, ahead: 3, behind: 0 }).base, "main");
  assert.equal(threadBase({ ...f, ahead: 0, behind: 2 }).base, "origin/main");
  assert.equal(threadBase({ ...f, ahead: 0, behind: 0 }).base, "origin/main");
  const d = threadBase({ ...f, ahead: 1, behind: 2 });
  assert.equal(d.base, "origin/main");
  assert.match(d.note!, /diverged/);
  assert.equal(threadBase({ ...f, ahead: 3, behind: 0 }).note, null);
  assert.equal(threadBase({ local: "main", origin: null, ahead: null, behind: null }).base, "main");
  assert.equal(threadBase({ local: null, origin: null, ahead: null, behind: null }).base, "HEAD");
  assert.equal(threadBase({ local: null, origin: "origin/main", ahead: null, behind: null }).base, "origin/main");
  assert.match(threadBase({ ...f, ahead: 1, behind: 0, fetchError: "boom" }).why, /fetch failed: boom/);
});

test("a local main ahead of origin is the base: unpushed work isn't left out", withDir(async (dir) => {
  const c = clones(dir);
  const mine = commit(c.work, "not pushed");
  const r = await threadFolder(c.project, "fix", c.home);
  assert.equal(head(r.folder), mine);
  assert.equal(r.start?.base, "main");
  assert.equal(r.start?.note, null);
}));

test("in a bare clone with its worktrees beside it (nixconfig's layout), the local main ahead is the base too", withDir(async (dir) => {
  clones(dir);
  const proj = join(dir, "proj"), bare = join(proj, ".bare");
  execFileSync("git", ["clone", "-q", "--bare", join(dir, "origin.git"), bare]);
  git(bare, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  git(bare, "fetch", "-q", "origin");
  git(bare, "remote", "set-head", "origin", "main");
  git(bare, "worktree", "add", "-q", join(proj, "main"), "main");
  const mine = commit(join(proj, "main"), "not pushed");
  const r = await threadFolder(projectOf(realpathSync(bare)), "fix", join(dir, "home"));
  assert.equal(r.folder, join(proj, "fix"));
  assert.equal(r.start?.base, "main");
  assert.equal(head(r.folder), mine);
}));

test("a local main behind origin isn't: the fetch brings origin's new commits, and the worktree starts there", withDir(async (dir) => {
  const c = clones(dir);
  const theirs = c.pushed("pushed after the clone");
  const r = await threadFolder(c.project, "fix", c.home);
  assert.equal(head(r.folder), theirs, "the fetch ran before the choice");
  assert.equal(r.start?.base, "origin/main");
}));

test("equal, the base is origin's", withDir(async (dir) => {
  const c = clones(dir);
  const r = await threadFolder(c.project, "fix", c.home);
  assert.equal(r.start?.base, "origin/main");
  assert.equal(head(r.folder), git(c.work, "rev-parse", "main"));
}));

test("diverged, the base is origin's and the brief says so", withDir(async (dir) => {
  const c = clones(dir);
  commit(c.work, "local only");
  const theirs = c.pushed("origin only");
  const opened: string[][] = [];
  const host: ThreadHost = {
    async open(_s, _f, argv) { opened.push(argv); return { terminal: "t1", space: null }; },
    async running() { return false; }, async focus() {}, async terminals() { return []; }, async kill() {},
  };
  const card = { id: "k7", title: "Fix it", prompt: "p", project: c.project.key, priority: 1, launch: "thread", factors: null, column: "todo",
    createdAt: 0, updatedAt: 0, movedAt: 0, startedAt: null, orchestrator: null, thread: null, review: null, waiting: [], error: null, attachments: [] } as unknown as Card;
  const logs: string[] = [];
  const s = await startThread(card, c.project, { host, cli: "hk", pi: ["pi"], taken: new Set(), home: c.home, log: (m) => logs.push(m) });
  assert.equal(head(s.ref.folder), theirs);
  const brief = opened[0].at(-1)!;
  assert.match(brief, /starts from origin\/main, not from the local main: they have diverged\. 1 commit\(s\) on the local main/);
  assert.ok(logs.some((l) => /k7: worktree from origin\/main: main and origin\/main have diverged/.test(l)), logs.join("\n"));
}));

test("without a remote, the local default branch", withDir(async (dir) => {
  const repo = join(dir, "solo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const sha = commit(repo, "first");
  const r = await threadFolder(projectOf(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir")), "fix", join(dir, "home"));
  assert.equal(head(r.folder), sha);
  assert.equal(r.start?.base, "main");
}));

test("a remote without origin/HEAD: its branch of the local default's name", withDir(async (dir) => {
  const c = clones(dir);
  git(c.work, "remote", "set-head", "origin", "-d");
  const theirs = c.pushed("pushed");
  const r = await threadFolder(c.project, "fix", c.home);
  assert.equal(r.start?.base, "origin/main");
  assert.equal(head(r.folder), theirs);
}));

test("a failed fetch stops nothing: the choice goes on with what's there", withDir(async (dir) => {
  const c = clones(dir);
  const mine = commit(c.work, "not pushed");
  git(c.work, "remote", "set-url", "origin", join(dir, "gone.git"));
  const r = await threadFolder(c.project, "fix", c.home);
  assert.equal(head(r.folder), mine);
  assert.match(r.start!.why, /fetch failed/);
}));

test("a fetch that hangs is cut at its bound, its transport included", withDir(async (dir) => {
  const c = clones(dir);
  const mine = commit(c.work, "not pushed");
  // An ssh that never answers, and holds git's stderr open as a real one would.
  const ssh = join(dir, "hang");
  const pidFile = join(dir, "hang.pid");
  writeFileSync(ssh, `#!${process.execPath}\nrequire("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 20000);\n`);
  chmodSync(ssh, 0o755);
  git(c.work, "config", "core.sshCommand", ssh);
  git(c.work, "remote", "set-url", "origin", "ssh://example.invalid/x.git");
  const t0 = Date.now();
  const r = await threadFolder(c.project, "fix", c.home, null, { fetchMs: 2000 });
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  assert.equal(head(r.folder), mine);
  assert.match(r.start!.why, /no answer in 2000 ms/);
  const pid = Number(readFileSync(pidFile, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 50 && alive(); i++) await new Promise((res) => setTimeout(res, 100));
  assert.equal(alive(), false, "the transport is killed with git");
}));

test("an old orchestrator's branch keeps priority (A24): no fetch, and the worktree starts from it", withDir(async (dir) => {
  const c = clones(dir);
  commit(c.work, "local main ahead");
  git(c.work, "branch", "feat/x", "HEAD~1");
  git(c.work, "checkout", "-q", "feat/x");
  const work = commit(c.work, "the old work");
  git(c.work, "checkout", "-q", "main");
  const before = git(c.work, "rev-parse", "origin/main");
  c.pushed("pushed");
  const r = await threadFolder(c.project, "fix", c.home, "feat/x");
  assert.equal(head(r.folder), work);
  assert.equal(r.start?.base, "feat/x");
  assert.equal(git(c.work, "rev-parse", "origin/main"), before, "no fetch");
}));
