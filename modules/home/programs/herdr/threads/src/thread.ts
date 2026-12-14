// A card started as a thread (threads/model.json, thread.start): a folder of its own (a
// worktree of its project, or ~/.herdr/threads/<slug> without one) and a Herdr tab running
// `pi --name <slug> --role thread` with the card's brief as its first message.

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { CONV_THREAD_SLUG_MAX, convThreadDir, convThreadSlug, convWorktreesDir } from "../../conventions/thread.js";
import { CONV_ROLES } from "../../conventions/roles.js";
import { attachedText } from "./herdr.ts";
import { priorText, type PriorWork } from "./prior.ts";
import { run } from "./run.ts";
import type { Card, Project, ThreadRef } from "./types.ts";
import { PRIORITIES } from "./types.ts";

/** A card's slug, unique among the other cards' threads: its title, else its title and id. */
export function threadSlug(card: Card, taken: Set<string>): string {
  const base = convThreadSlug(card.title);
  if (!taken.has(base)) return base;
  const suffix = `-${card.id}`;
  return `${convThreadSlug(base.slice(0, CONV_THREAD_SLUG_MAX - suffix.length))}${suffix}`;
}

/**
 * `pi --name <slug> --role thread --approve "<first message>"`, with `--session-id` when the thread
 * has one: Pi opens the folder's session of that id, or makes it, so the same argv resumes it (O15).
 * --approve trusts the worktree's project files, as a worker's `pi --approve` does: the registry
 * made that worktree, and without it a new thread stops at "Trust project folder?".
 */
export const threadArgv = (slug: string, brief: string, pi: string[] = ["pi"], session?: string | null) =>
  [...pi, "--name", slug, "--role", CONV_ROLES.thread, ...(session ? ["--session-id", session] : []), "--approve", brief];

/** A resumed thread's message: its session holds the brief already. */
export function threadResumeText(card: Card, cli: string): string {
  return `Card ${card.id} is back in progress (${card.title}). Pick up where you left off, and report with the same commands: ${cli} status/claim/review ${card.id} …`;
}

/** A thread reopened by a click (after a restart): it waits for the person, nothing more. */
export function threadReopenText(card: Card, cli: string): string {
  return `Card ${card.id} (${card.title}) was reopened in this session, after a restart. Don't resume the work yet: say in one or two lines where you were and wait for the person. Report later with the same commands: ${cli} status/claim/review ${card.id} …`;
}

/**
 * The thread's first message: its task, what an old orchestrator already did of it (A24), and the
 * registry commands it reports with (thread.md).
 */
export function threadBrief(card: Card, cli: string, prior?: PriorWork | null, baseNote?: string | null): string {
  // A quick-thread is a conversation: no project, no worktree, nothing to review.
  if (card.quick) return `${card.prompt.trim() || card.title}
${attachedText(card)}
This is a quick thread: a question or a small task with no project and no worktree. Answer it here; there is no review. Your card id is ${card.id}; you may say what you are doing with: ${cli} status ${card.id} "<one sentence>"`;
  return `Card ${card.id} (${PRIORITIES[card.priority]} priority): ${card.title}

${card.prompt.trim() || "(no details beyond the title)"}
${attachedText(card)}${prior ? `\n${priorText(card, prior)}\n` : ""}${baseNote ? `\n${baseNote}\n` : ""}
Your card id is ${card.id}. Report to the registry with exactly this command (it reaches the daemon that started you):
${cli} status ${card.id} "<one sentence>"
${cli} claim ${card.id} <resource>   (then release ${card.id} <resource>)
${cli} review ${card.id} "<summary>"`;
}

const git = (cwd: string, args: string[]) => run("git", ["-C", cwd, ...args], { timeout: 30_000 });
/** What a thread's base is chosen from (A26): the repo's default branch, locally and on origin. */
export interface BaseFacts {
  /** The local default branch (`main`), null when the repo has none. */
  local: string | null;
  /** origin's default branch (`origin/main`), null without a remote. */
  origin: string | null;
  /** Commits on local only, and on origin only; null when git couldn't compare them. */
  ahead: number | null;
  behind: number | null;
  /** Why the fetch before failed, if it did. */
  fetchError?: string | null;
}

export interface ThreadBase { base: string; why: string; note: string | null }

/**
 * A thread's base is the more advanced of the local default branch and origin's (A26): the local
 * one when it contains origin's, so unpushed work is never left out; origin's when the local one
 * is behind or equal, so a stale main is never a base. Diverged, origin's, and the brief says so.
 */
export function threadBase(f: BaseFacts): ThreadBase {
  const fetched = f.fetchError ? ` (fetch failed: ${f.fetchError}; with what was there)` : "";
  if (!f.origin) return { base: f.local ?? "HEAD", why: `no remote default branch: the local ${f.local ?? "HEAD"}`, note: null };
  if (!f.local) return { base: f.origin, why: `no local default branch: ${f.origin}${fetched}`, note: null };
  if (f.ahead === null || f.behind === null) return { base: f.origin, why: `couldn't compare ${f.local} with ${f.origin}: ${f.origin}${fetched}`, note: null };
  if (f.ahead > 0 && f.behind === 0) return { base: f.local, why: `${f.local} contains ${f.origin} and is ${f.ahead} commit(s) ahead${fetched}`, note: null };
  if (f.ahead === 0) return { base: f.origin, why: f.behind ? `${f.local} is ${f.behind} commit(s) behind ${f.origin}${fetched}` : `${f.local} is ${f.origin}${fetched}`, note: null };
  return {
    base: f.origin, why: `${f.local} and ${f.origin} have diverged (${f.ahead} local, ${f.behind} on origin): ${f.origin}${fetched}`,
    note: `Your worktree starts from ${f.origin}, not from the local ${f.local}: they have diverged. ${f.ahead} commit(s) on the local ${f.local} aren't on ${f.origin}, and so aren't in your base; ${f.origin} has ${f.behind} the local ${f.local} hasn't. If your task needs those local commits, tell the person before you build on them.`,
  };
}

/**
 * `git fetch origin`, bounded: past `ms` its whole process group is killed (ssh or a credential
 * helper included, which would keep a pipe open) and the start goes on with what's there. Null
 * when it worked, else why not.
 */
export function fetchOrigin(cwd: string, ms: number): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false, err = "";
    const done = (e: string | null) => { if (settled) return; settled = true; clearTimeout(timer); resolve(e); };
    const child = spawn("git", ["-C", cwd, "fetch", "--quiet", "origin"], {
      detached: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    const timer = setTimeout(() => {
      try { process.kill(-child.pid!, "SIGKILL"); } catch {}
      done(`no answer in ${ms} ms`);
    }, ms);
    child.stderr!.on("data", (d) => { err += d; });
    child.on("error", (e) => done(e.message));
    child.on("exit", (code) => done(code === 0 ? null : err.trim().slice(0, 200) || `exit ${code}`));
  });
}

/** The facts for threadBase, after a bounded fetch of origin (its failure stops nothing). */
export async function baseFacts(repo: string, fetchMs = 20_000): Promise<BaseFacts> {
  const remote = (await git(repo, ["remote", "get-url", "origin"])).code === 0;
  const fetchError = remote ? await fetchOrigin(repo, fetchMs) : null;
  const ref = async (r: string) => (await git(repo, ["rev-parse", "--verify", "--quiet", `${r}^{commit}`])).code === 0;
  let origin = remote ? (await git(repo, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])).stdout.trim() || null : null;
  let local = origin ? origin.replace(/^origin\//, "") : null;
  if (!local) local = (await git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() || null;
  // A remote without origin/HEAD (added by hand, never set-head): its branch of the same name.
  if (remote && !origin && local && await ref(`refs/remotes/origin/${local}`)) origin = `origin/${local}`;
  if (origin && !await ref(origin)) origin = null;
  if (local && !await ref(`refs/heads/${local}`)) local = null;
  let ahead: number | null = null, behind: number | null = null;
  if (local && origin) {
    const c = await git(repo, ["rev-list", "--left-right", "--count", `refs/heads/${local}...${origin}`]);
    const m = /^(\d+)\s+(\d+)/.exec(c.stdout.trim());
    if (c.code === 0 && m) { ahead = Number(m[1]); behind = Number(m[2]); }
  }
  return { local, origin, ahead, behind, fetchError };
}

const parentDir = (p: string) => p.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
const baseName = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? "";

/**
 * The thread's folder. In a project: a worktree on branch <slug>, where the repo's worktrees
 * already are (beside its bare clone, or where most of its others live), else under
 * ~/.herdr/worktrees/<project>, as my-worktree places them. Reused when it is there already,
 * so a start that failed later can run again. A new branch starts from `base`, where an old
 * orchestrator's work is (A24), else from the more advanced of the local default branch and
 * origin's, after a fetch (A26: threadBase), which `start` tells.
 */
export async function threadFolder(project: Project | null, slug: string, home = homedir(), base?: string | null, o: { fetchMs?: number } = {}): Promise<{ folder: string; branch: string | null; start?: ThreadBase }> {
  if (!project) {
    const folder = convThreadDir(home, slug);
    await mkdir(folder, { recursive: true });
    return { folder, branch: null };
  }
  const common: string = JSON.parse(project.key)[1];
  const bare = (await git(common, ["rev-parse", "--is-bare-repository"])).stdout.trim() === "true";
  const main = bare ? common : common.replace(/\/\.git$/, "");
  const list = await git(main, ["worktree", "list", "--porcelain"]);
  if (list.code !== 0) throw new Error(`git worktree list in ${main}: ${list.stderr.slice(0, 200)}`);
  const trees = list.stdout.split(/\n\n+/).map((b) => {
    const lines = b.split("\n");
    return { path: lines.find((l) => l.startsWith("worktree "))?.slice(9) ?? "", bare: lines.includes("bare"), branch: lines.find((l) => l.startsWith("branch "))?.slice(18) ?? null };
  }).filter((t) => t.path);
  const counts = new Map<string, number>();
  for (const t of trees) if (!t.bare && t.path !== main) counts.set(parentDir(t.path), (counts.get(parentDir(t.path)) ?? 0) + 1);
  const best = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  const root = bare && baseName(common).startsWith(".") ? parentDir(common) : best ?? `${convWorktreesDir(home)}/${project.name.replace(/\//g, "-")}`;
  const folder = `${root}/${slug}`;
  const there = trees.find((t) => t.path === folder);
  if (there) return { folder, branch: there.branch };
  if (existsSync(folder)) throw new Error(`${folder} exists and isn't a worktree of ${project.name}`);
  const local = (await git(main, ["show-ref", "--verify", "--quiet", `refs/heads/${slug}`])).code === 0;
  if (local) {
    const r = await git(main, ["worktree", "add", folder, slug]);
    if (r.code !== 0) throw new Error(`git worktree add ${folder}: ${r.stderr.slice(0, 300)}`);
    return { folder, branch: slug };
  }
  const start = base ? { base, why: `the previous work's base (A24)`, note: null } : threadBase(await baseFacts(main, o.fetchMs));
  const r = await git(main, ["worktree", "add", "--no-track", "-b", slug, folder, start.base]);
  if (r.code !== 0) throw new Error(`git worktree add ${folder}: ${r.stderr.slice(0, 300)}`);
  return { folder, branch: slug, start };
}

/**
 * Whether a terminal's program still runs, from `hc get --json`. A Herdr tab's terminal is
 * `zsh -lic '"$@"; exec "$0" -li' … <argv>`, kept after its program: hc shows no foreground
 * while it starts, then the program's, then the shell's own, `zsh -li`, once the program exited.
 * Seen on Herdr's sandbox (phase 2c). A tab Herdr restores after a restart is a bare login shell
 * (`/bin/zsh -l`, flags only): there the shell is the terminal's own program, and nothing of
 * the thread runs until something else is in the foreground. Started by `hc run -- pi …` (no
 * window), Pi is the terminal's own process, and shows blanked arguments: not a shell, so it runs.
 */
export function programRuns(t: { state?: string; pid?: number; argv?: string[]; foreground?: { pid?: number; argv?: string[]; name?: string } | null }): boolean {
  if (t.state !== "live") return false;
  const bare = Boolean(t.argv?.length) && t.argv!.slice(1).every((a) => a.startsWith("-"));
  const fg = t.foreground;
  if (!fg?.pid) return !bare;
  if (fg.pid !== t.pid) return true;
  const shell = /^-?(zsh|bash|sh|fish|dash|ksh)$/.test((fg.argv?.[0] ?? fg.name ?? "").split("/").pop()!);
  if (!shell) return true;
  return !bare && JSON.stringify(fg.argv) === JSON.stringify(t.argv);
}

/** hc's view of a terminal (`hc ls --json`): a thread's workers are its children. */
export interface HcTerminal { address: string; name?: string | null; parent?: string | null; status?: string | null; state?: string; cwd?: string }

/** Where threads run: Herdr's window, and hc for their terminals. */
export interface ThreadHost {
  /** A tab running argv: in `space` when it still exists, else in a space of its own. */
  open(slug: string, folder: string, argv: string[], space?: string | null): Promise<{ terminal: string; space: string | null }>;
  /**
   * Whether the terminal's program still runs: false when it's gone, or when only the shell
   * hc keeps in a Herdr tab after its program exits is left; null when hc can't tell.
   */
  running(terminal: string): Promise<boolean | null>;
  /** Shows the terminal in the window. */
  focus(terminal: string): Promise<void>;
  terminals(): Promise<HcTerminal[] | null>;
  kill(terminal: string): Promise<void>;
}

const json = (s: string) => { try { return JSON.parse(s); } catch { return null; } };

export const threadHost: ThreadHost = {
  async open(slug, folder, argv, home) {
    // A resumed thread goes back to its space, as a new tab.
    if (home) {
      const t = await run("herdr-app", ["do", "tab.new", "--space", home, "--name", slug, "--folder", folder, "--argv", JSON.stringify(argv), "--focus", "false"], { timeout: 30_000 });
      const made = json(t.stdout);
      if (t.code === 0 && made?.terminal) return { terminal: made.terminal, space: made.space ?? home };
    }
    // A space of its own, named after it, left in the background: the registry starts it, the
    // person didn't ask to look at it now.
    const r = await run("herdr-app", ["do", "space.new", "--name", slug, "--folder", folder, "--tab", slug, "--argv", JSON.stringify(argv), "--focus", "false"], { timeout: 30_000 });
    const out = json(r.stdout);
    if (r.code === 0 && out?.terminal) return { terminal: out.terminal, space: out.space ?? null };
    // No window: hc with Herdr's labels, as `herdr-app` would. Not the daemon's
    // child, which may itself run in a terminal.
    const space = `sp${randomBytes(16).toString("hex")}`, tab = `tb${randomBytes(16).toString("hex")}`;
    const h = await run("hc", ["run", "--json", "--bg", "--no-parent", "--outlive-parent", "--name", slug, "--cwd", folder,
      "--label", `herdr.space=${space}`, "--label", `herdr.tab=${tab}`, "--", ...argv], { timeout: 90_000 });
    const made = json(h.stdout);
    if (h.code !== 0 || !made?.address) throw new Error(`couldn't start thread ${slug}: ${String(out?.error ?? r.stderr ?? "").slice(0, 200)} / ${(h.stderr || h.stdout).slice(0, 200)}`);
    return { terminal: made.address, space };
  },
  async running(terminal) {
    const r = await run("hc", ["get", "--json", terminal], { timeout: 10_000 });
    const t = json(r.stdout);
    if (r.code !== 0) return t?.error?.kind === "not_found" ? false : null;
    if (!t) return null;
    return programRuns(t);
  },
  async focus(terminal) {
    const r = await run("herdr-app", ["do", "agent.focus", "--terminal", terminal], { timeout: 10_000 });
    if (r.code !== 0) throw new Error(`agent.focus ${terminal}: ${(r.stderr || r.stdout).slice(0, 200)}`);
  },
  async terminals() {
    const r = await run("hc", ["ls", "--json"], { timeout: 10_000 });
    return r.code === 0 ? json(r.stdout)?.terminals ?? null : null;
  },
  async kill(terminal) {
    const r = await run("hc", ["kill", "--json", terminal], { timeout: 30_000 });
    if (r.code !== 0) throw new Error(`hc kill ${terminal}: ${(r.stderr || r.stdout).slice(0, 200)}`);
  },
};

export type ThreadStart = { ref: ThreadRef; how: "started" | "resumed" | "focused" };

/**
 * Starts a card's thread: its folder, then its tab. A card that had one (back from Review or
 * Backlog) never gets a second `pi --name <slug>` (O15): its Pi still running is shown, a
 * closed one is resumed from its session. When hc can't tell which, it throws, and the card
 * waits in To-do for the next try.
 */
export async function startThread(card: Card, project: Project | null, o: { host: ThreadHost; cli: string; pi: string[]; taken: Set<string>; home?: string; log?: (m: string) => void; prior?: PriorWork | null; fetchMs?: number; reopen?: boolean }): Promise<ThreadStart> {
  const prev = card.thread;
  if (prev?.terminal) {
    const running = await o.host.running(prev.terminal);
    if (running === null) throw new Error(`can't tell whether thread ${prev.slug}'s Pi still runs in ${prev.terminal} (hc get failed)`);
    if (running) {
      await o.host.focus(prev.terminal).catch((e) => o.log?.(`${card.id}: ${(e as Error).message}`));
      return { ref: prev, how: "focused" };
    }
  }
  const slug = prev?.slug ?? threadSlug(card, o.taken);
  const { folder, branch, start } = await threadFolder(project, slug, o.home, o.prior?.base, { fetchMs: o.fetchMs });
  if (start) o.log?.(`${card.id}: worktree from ${start.base}: ${start.why}`);
  // A thread started before sessions were recorded can't be resumed: it starts afresh.
  const resumed = Boolean(prev?.session);
  const session = prev?.session ?? randomUUID();
  const text = resumed ? (o.reopen ? threadReopenText : threadResumeText)(card, o.cli) : threadBrief(card, o.cli, o.prior, start?.note);
  const { terminal, space } = await o.host.open(slug, folder, threadArgv(slug, text, o.pi, session), prev?.space ?? null);
  // The shell its old tab kept after Pi exited: closed, so the space keeps one tab for it.
  if (prev?.terminal && prev.terminal !== terminal) await o.host.kill(prev.terminal).catch(() => {});
  return { ref: { slug, folder, branch, terminal, space, session }, how: resumed ? "resumed" : "started" };
}
