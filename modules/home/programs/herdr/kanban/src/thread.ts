// A card started as a thread (threads/model.json, thread.start): a folder of its own (a
// worktree of its project, or ~/.herdr/threads/<slug> without one) and a Herdr tab running
// `pi --name <slug> --role thread` with the card's brief as its first message. Beside the
// dispatch to project orchestrators (herdr.ts) until E19 makes it the only way.
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { CONV_THREAD_SLUG_MAX, convThreadDir, convThreadSlug, convWorktreesDir } from "../../conventions/thread.js";
import { CONV_ROLES } from "../../conventions/roles.js";
import { attachedText } from "./herdr.ts";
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

export const threadArgv = (slug: string, brief: string, pi: string[] = ["pi"]) => [...pi, "--name", slug, "--role", CONV_ROLES.thread, brief];

/** The thread's first message: its task, and the registry commands it reports with (thread.md). */
export function threadBrief(card: Card, cli: string): string {
  return `Card ${card.id} (${PRIORITIES[card.priority]} priority): ${card.title}

${card.prompt.trim() || "(no details beyond the title)"}
${attachedText(card)}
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
 * so a start that failed later can run again.
 */
export async function threadFolder(project: Project | null, slug: string, home = homedir()): Promise<{ folder: string; branch: string | null }> {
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
  const add = local ? ["worktree", "add", folder, slug] : ["worktree", "add", "--no-track", "-b", slug, folder, origin || "HEAD"];
  const r = await git(main, add);
  if (r.code !== 0) throw new Error(`git worktree add ${folder}: ${r.stderr.slice(0, 300)}`);
  return { folder, branch: slug };
}

/** hc's view of a terminal (`hc ls --json`): a thread's workers are its children. */
export interface HcTerminal { address: string; name?: string | null; parent?: string | null; status?: string | null; state?: string; cwd?: string }

/** Where threads run: Herdr's window, and hc for their terminals. */
export interface ThreadHost {
  open(slug: string, folder: string, argv: string[]): Promise<{ terminal: string; space: string | null }>;
  terminals(): Promise<HcTerminal[] | null>;
  kill(terminal: string): Promise<void>;
}

const json = (s: string) => { try { return JSON.parse(s); } catch { return null; } };

export const threadHost: ThreadHost = {
  async open(slug, folder, argv) {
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
  async terminals() {
    const r = await run("hc", ["ls", "--json"], { timeout: 10_000 });
    return r.code === 0 ? json(r.stdout)?.terminals ?? null : null;
  },
  async kill(terminal) {
    const r = await run("hc", ["kill", "--json", terminal], { timeout: 30_000 });
    if (r.code !== 0) throw new Error(`hc kill ${terminal}: ${(r.stderr || r.stdout).slice(0, 200)}`);
  },
};

/** Starts a card's thread: its folder, then its tab. */
export async function startThread(card: Card, project: Project | null, o: { host: ThreadHost; cli: string; pi: string[]; taken: Set<string>; home?: string }): Promise<ThreadRef> {
  const slug = card.thread?.slug ?? threadSlug(card, o.taken);
  const { folder, branch } = await threadFolder(project, slug, o.home);
  const { terminal, space } = await o.host.open(slug, folder, threadArgv(slug, threadBrief(card, o.cli), o.pi));
  return { slug, folder, branch, terminal, space };
}
