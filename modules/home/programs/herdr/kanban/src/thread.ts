// A card started as a thread (threads/model.json, thread.start): a folder of its own (a
// worktree of its project, or ~/.herdr/threads/<slug> without one) and a Herdr tab running
// `pi --name <slug> --role thread` with the card's brief as its first message. Beside the
// dispatch to project orchestrators (herdr.ts) until E19 makes it the only way.
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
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
 * `pi --name <slug> --role thread "<first message>"`, with `--session-id` when the thread has one:
 * Pi opens the folder's session of that id, or makes it, so the same argv resumes it (O15).
 */
export const threadArgv = (slug: string, brief: string, pi: string[] = ["pi"], session?: string | null) =>
  [...pi, "--name", slug, "--role", CONV_ROLES.thread, ...(session ? ["--session-id", session] : []), brief];

/** A resumed thread's message: its session holds the brief already. */
export function threadResumeText(card: Card, cli: string): string {
  return `Card ${card.id} is back in progress (${card.title}). Pick up where you left off, and report with the same commands: ${cli} status/claim/review ${card.id} …`;
}

/**
 * The thread's first message: its task, what an old orchestrator already did of it (A24), and the
 * registry commands it reports with (thread.md).
 */
export function threadBrief(card: Card, cli: string, prior?: PriorWork | null): string {
  return `Card ${card.id} (${PRIORITIES[card.priority]} priority): ${card.title}

${card.prompt.trim() || "(no details beyond the title)"}
${attachedText(card)}${prior ? `\n${priorText(card, prior)}\n` : ""}
Your card id is ${card.id}. Report to the registry with exactly this command (it reaches the daemon that started you):
${cli} status ${card.id} "<one sentence>"
${cli} claim ${card.id} <resource>   (then release ${card.id} <resource>)
${cli} review ${card.id} "<summary>"`;
}

const git = (cwd: string, args: string[]) => run("git", ["-C", cwd, ...args], { timeout: 30_000 });
const parentDir = (p: string) => p.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
const baseName = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? "";

/**
 * The thread's folder. In a project: a worktree on branch <slug>, where the repo's worktrees
 * already are (beside its bare clone, or where most of its others live), else under
 * ~/.herdr/worktrees/<project>, as nix-worktree places them. Reused when it is there already,
 * so a start that failed later can run again. A new branch starts from origin's default branch,
 * or from `base`: the branch an old orchestrator's work is on (A24).
 */
export async function threadFolder(project: Project | null, slug: string, home = homedir(), base?: string | null): Promise<{ folder: string; branch: string | null }> {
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
  const origin = (await git(main, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])).stdout.trim();
  const add = local ? ["worktree", "add", folder, slug] : ["worktree", "add", "--no-track", "-b", slug, folder, base || origin || "HEAD"];
  const r = await git(main, add);
  if (r.code !== 0) throw new Error(`git worktree add ${folder}: ${r.stderr.slice(0, 300)}`);
  return { folder, branch: slug };
}

/**
 * Whether a terminal's program still runs, from `hc get --json`. A Herdr tab's terminal is
 * `zsh -lic '"$@"; exec "$0" -li' … <argv>`, kept after its program: hc shows no foreground
 * while it starts, then the program's, then the shell's own, `zsh -li`, once the program exited.
 * Seen on Herdr's sandbox (phase 2c).
 */
export function programRuns(t: { state?: string; pid?: number; argv?: string[]; foreground?: { pid?: number; argv?: string[] } | null }): boolean {
  if (t.state !== "live") return false;
  const fg = t.foreground;
  if (!fg?.pid) return true;
  return fg.pid !== t.pid || JSON.stringify(fg.argv) === JSON.stringify(t.argv);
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
    // No window: hc with Herdr's labels, as herdr.ts starts an orchestrator. Not the daemon's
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
export async function startThread(card: Card, project: Project | null, o: { host: ThreadHost; cli: string; pi: string[]; taken: Set<string>; home?: string; log?: (m: string) => void; prior?: PriorWork | null }): Promise<ThreadStart> {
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
  const { folder, branch } = await threadFolder(project, slug, o.home, o.prior?.base);
  // A thread started before sessions were recorded can't be resumed: it starts afresh.
  const resumed = Boolean(prev?.session);
  const session = prev?.session ?? randomUUID();
  const text = resumed ? threadResumeText(card, o.cli) : threadBrief(card, o.cli, o.prior);
  const { terminal, space } = await o.host.open(slug, folder, threadArgv(slug, text, o.pi, session), prev?.space ?? null);
  // The shell its old tab kept after Pi exited: closed, so the space keeps one tab for it.
  if (prev?.terminal && prev.terminal !== terminal) await o.host.kill(prev.terminal).catch(() => {});
  return { ref: { slug, folder, branch, terminal, space, session }, how: resumed ? "resumed" : "started" };
}
