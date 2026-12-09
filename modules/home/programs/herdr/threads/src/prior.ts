// The work an old project orchestrator did on a card, found again when the person sends the
// card back from Review (A24): the card kept only its review text and the orchestrator's
// terminal, not the branch. findPriorWork is pure; gatherPrior reads git and Pi's sessions,
// read-only, for it. Only git-checked facts give certainty: a name the review or the
// orchestrator's session gives that is a live branch or worktree, or that a merge on the default
// branch names. Names alike and commits in the time window are leads for the thread, never a base.
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { convThreadSlug } from "../../conventions/thread.js";
import { run } from "./run.ts";
import type { Card, Project } from "./types.ts";

export interface GitRef {
  name: string;
  sha: string;
  /** Holds no commit the local default branch lacks. */
  inDefault: boolean;
  inOrigin: boolean;
}
export interface GitTree { path: string; branch: string | null; bare: boolean }
export interface GitCommit { sha: string; date: number; subject: string; inOrigin: boolean }
/** One Pi session's part about the card (cardSegment), and the folder it ran in. */
export interface SessionPart { file: string; cwd: string | null; text: string }

export interface PriorFacts {
  /** The local default branch ("main"), and origin's ("origin/main"), which threads start from. */
  defaultBranch: string | null;
  origin: string | null;
  /** The repo's own folder (a bare clone's, or the main worktree's). */
  main: string | null;
  refs: GitRef[];
  worktrees: GitTree[];
  /** Merge commits on the default branch since the card started (their date: the author's). */
  merges: GitCommit[];
  /** Commits on the default branch authored between the card's start and its review. */
  window: GitCommit[];
  sessions: SessionPart[];
  /** What couldn't be read. */
  errors: string[];
}

export interface PriorWork {
  confidence: "sure" | "maybe" | "none";
  /** The branch the work was done on. */
  branch?: string;
  /** A worktree that still holds it: uncommitted work lives only there. */
  worktree?: string;
  /** Already in a branch: origin's default (threads start there) or only the local one. */
  merged?: { into: string; sha: string };
  /** The ref the thread's worktree starts from, when it isn't origin's default branch. */
  base?: string;
  evidence: string[];
  /** Where the thread may look, when nothing is sure. */
  leads: string[];
}

export const noFacts = (): PriorFacts => ({ defaultBranch: null, origin: null, main: null, refs: [], worktrees: [], merges: [], window: [], sessions: [], errors: [] });

/** A card an old project orchestrator worked on and reviewed, never run as a thread since. */
export const inherited = (c: Pick<Card, "orchestrator" | "thread" | "review">) => Boolean(c.orchestrator && !c.thread && c.review);

const BRANCH = String.raw`[\w.+-]+(?:/[\w.+-]+)*`;
const trimName = (s: string) => s.replace(/[.,;:!?)\]'"`]+$/, "");
const short = (sha: string) => sha.slice(0, 8);
const fmt = (t: number) => new Date(t).toISOString().slice(0, 16).replace("T", " ");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const mergedBranch = (subject: string) => /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(subject)?.[1]?.replace(/^origin\//, "") ?? null;

/** The words of a card's title that may name its branch (4 letters or more). */
const titleWords = (title: string) => new Set(convThreadSlug(title).split("-").filter((w) => w.length >= 4));

/**
 * The names a review gives as its branch: after "branch"/"branche", any; after "on"/"sur", only a
 * name git knows; a name shaped like a branch (feat/…); anywhere, a branch git knows whose name
 * can't be a plain word (it has a / or a -): "main" in "the main thing" is none.
 */
export function citedNames(review: string, known: Set<string>): string[] {
  const out: string[] = [];
  const add = (n: string) => { const t = trimName(n); if (t && !out.includes(t)) out.push(t); };
  for (const m of review.matchAll(new RegExp(`\\b(?:branch|branche|branches)\\s+\\x60?(${BRANCH})`, "gi"))) add(m[1]);
  for (const m of review.matchAll(new RegExp(`\\b(?:on|sur|onto|in|into|dans)\\s+\\x60?(${BRANCH})`, "gi"))) if (known.has(trimName(m[1]))) add(m[1]);
  for (const m of review.matchAll(/(?<![\w/.~-])((?:feat|fix|chore|refactor|docs|test|perf|wip|exp|build|ci|style)\/[\w.+/-]+)/g)) add(m[1]);
  for (const n of known) if (/[/-]/.test(n) && new RegExp(`(?<![\\w/.-])${escape(n)}(?![\\w/-])`).test(review)) add(n);
  return out;
}

/** Absolute paths in the review. */
const citedPaths = (review: string) => [...review.matchAll(/(?<![\w.~-])(\/(?:[\w.@+-]+\/)*[\w.@+-]+)\/?/g)].map((m) => m[1]);

/**
 * The part of a session about the card: from the kanban's message for it ("Kanban card k3" to an
 * orchestrator, "Card k3" to a thread) up to its review, or the next card's message. Empty when
 * the session never got the card. The message itself shows the review command with a placeholder
 * (review k3 "<summary>"): that one isn't the review.
 */
export function cardSegment(id: string, text: string, max = 4 << 20): string {
  const m = new RegExp(`(?:Kanban card|Card) ${id}\\b`).exec(text);
  if (!m) return "";
  const start = m.index;
  const done = new RegExp(`review ${id} \\\\?["'](?!<)`, "g");
  done.lastIndex = start + 1;
  const reviewAt = done.exec(text)?.index ?? -1;
  const next = new RegExp(`Kanban card (?!${id}\\b)k\\d+\\b`, "g");
  next.lastIndex = start + 1;
  const other = next.exec(text)?.index ?? -1;
  let end = text.length;
  if (other > 0) end = Math.min(end, other);
  if (reviewAt > 0) end = Math.min(end, reviewAt + 2000);
  return text.slice(start, Math.min(end, start + max));
}

/** Branches a session made: git worktree add … -b <name>, checkout -b, switch -c. */
export function sessionBranches(text: string): string[] {
  const out: string[] = [];
  const pats = [
    new RegExp(`worktree add\\b[^\\n"]{0,240}?\\s-[bB]\\s+(${BRANCH})`, "g"),
    new RegExp(`\\b(?:checkout\\s+-[bB]|switch\\s+-[cC])\\s+(${BRANCH})`, "g"),
  ];
  for (const p of pats) for (const m of text.matchAll(p)) { const n = trimName(m[1]); if (!out.includes(n)) out.push(n); }
  return out;
}

export function findPriorWork(card: Pick<Card, "id" | "title" | "review">, f: PriorFacts): PriorWork {
  const evidence = f.errors.map((e) => `couldn't read ${e}`);
  const leads: string[] = [];
  const refs = new Map(f.refs.map((r) => [r.name, r]));
  const merges = new Map<string, GitCommit>();
  for (const m of f.merges) { const b = mergedBranch(m.subject); if (b && !merges.has(b)) merges.set(b, m); }
  const trees = f.worktrees.filter((t) => !t.bare && t.path);
  // Never the repo's own folder or the default branch's worktree: the person's checkout.
  const own = (t: GitTree) => t.path !== f.main && t.branch !== f.defaultBranch;
  const into = (inOrigin: boolean) => (inOrigin || !f.origin ? f.origin ?? f.defaultBranch ?? "HEAD" : f.defaultBranch ?? "HEAD");
  const merged = (branch: string | undefined, inOrigin: boolean, sha: string, why: string): PriorWork => ({
    confidence: "sure", ...(branch ? { branch } : {}), merged: { into: into(inOrigin), sha },
    ...(f.origin && !inOrigin && f.defaultBranch ? { base: f.defaultBranch } : {}), evidence: [...evidence, why], leads,
  });

  // A name is certain only when git still knows it, or a merge on the default branch names it.
  const check = (name: string, why: string): PriorWork | null => {
    if (f.defaultBranch && (name === f.defaultBranch || name === f.origin)) {
      const tip = refs.get(f.defaultBranch);
      const inOrigin = f.window.length ? f.window.every((c) => c.inOrigin) : tip?.inOrigin ?? false;
      const seen = f.window.length
        ? `; ${f.window.length} commit(s) on it between the card's start and its review, ${inOrigin ? "all" : "not all"} in ${f.origin ?? "origin"}`
        : `; no commit on it is dated in the card's time (rebased or signed since?), and its tip ${short(tip?.sha ?? "")} is ${inOrigin ? "" : "not "}in ${f.origin ?? "origin"}`;
      return merged(f.defaultBranch, inOrigin, f.window[0]?.sha ?? tip?.sha ?? "", `${why}: the default branch${seen}`);
    }
    const r = refs.get(name);
    if (r) {
      if (r.inOrigin || r.inDefault) return merged(name, r.inOrigin, r.sha, `${why}; branch ${name} (${short(r.sha)}) is merged into ${into(r.inOrigin)}`);
      const tree = trees.find((t) => t.branch === name && own(t));
      return {
        confidence: "sure", branch: name, ...(tree ? { worktree: tree.path } : {}), base: name, leads,
        evidence: [...evidence, `${why}; branch ${name} is there (${short(r.sha)}), not merged${tree ? `, checked out in ${tree.path}` : ""}`],
      };
    }
    const m = merges.get(name);
    if (m) return merged(name, m.inOrigin, m.sha, `${why}; the branch is gone, merged into ${into(m.inOrigin)} by ${short(m.sha)} "${m.subject}" (${fmt(m.date)})`);
    return null;
  };

  const review = card.review ?? "";
  for (const p of citedPaths(review)) {
    const t = trees.find((x) => x.path === p);
    if (t && own(t) && t.branch) {
      const w = check(t.branch, `the review names the worktree ${t.path}`);
      if (w) return { ...w, worktree: t.path };
    }
  }
  const known = new Set([...refs.keys(), ...merges.keys(), ...(f.defaultBranch ? [f.defaultBranch] : [])]);
  const cited = citedNames(review, known);
  // "branch feat/x, not merged into main yet": the default branch only counts when the review
  // names no other branch git can't account for.
  const isDefault = (n: string) => n === f.defaultBranch || n === f.origin;
  let lost = false;
  for (const n of [...cited.filter((n) => !isDefault(n)), ...cited.filter(isDefault)]) {
    if (isDefault(n) && lost) { leads.push(`${n}: the review names it too, but beside a branch that is gone: the work may be merged there`); continue; }
    const w = check(n, `the review names ${n}`);
    if (w) return w;
    lost = true;
    leads.push(`${n}: the review names it, but no branch, worktree or merge of it is left (deleted, renamed, rebased?)`);
  }
  evidence.push(cited.length ? `the review names ${cited.join(", ")}: none is a branch, a worktree or a merge git knows` : "the review names no branch or worktree");

  // The orchestrator's session, then its workers': the branches it made for this card.
  const about = f.sessions.filter((s) => s.text);
  for (const s of about) {
    for (const n of sessionBranches(s.text)) {
      const w = check(n, `the session ${s.file} made branch ${n} for ${card.id}`);
      if (w) return w;
      leads.push(`${n}: the session ${s.file} made it for ${card.id}, but no branch or merge of it is left`);
    }
  }
  const workerDir = new RegExp(`/${card.id}-[^/]*$`);
  for (const s of f.sessions) {
    if (!s.cwd || !workerDir.test(s.cwd)) continue;
    const t = trees.find((x) => x.path === s.cwd);
    if (t?.branch && own(t)) {
      const w = check(t.branch, `a worker of ${card.id} worked in ${t.path} (session ${s.file})`);
      if (w) return { ...w, worktree: t.path };
    }
    leads.push(`a worker of ${card.id} worked in ${s.cwd} (session ${s.file}); that folder is no worktree any more`);
  }
  evidence.push(f.sessions.length ? `${f.sessions.length} session(s) of the project from the card's time: ${about.length} about ${card.id}, no branch in them git knows` : "no session of the project's from the card's time");

  // Names alike, and the commits of its time: leads only.
  const words = titleWords(card.title);
  const mine = new RegExp(`(^|[-_/])${card.id}($|[-_])`);
  const alike = (name: string) => {
    const last = name.split("/").pop() ?? name;
    if (mine.test(last)) return true;
    const hits = last.toLowerCase().split(/[^a-z0-9]+/).filter((p) => words.has(p)).length;
    return words.size > 0 && hits >= Math.min(2, words.size);
  };
  for (const r of f.refs) if (r.name !== f.defaultBranch && alike(r.name)) leads.push(`branch ${r.name} (${short(r.sha)}${r.inDefault ? ", merged" : ""}): its name is close to the card's`);
  for (const t of trees) if (own(t) && alike(t.path.split("/").pop() ?? "") && !(t.branch && alike(t.branch))) leads.push(`worktree ${t.path} (${t.branch ?? "detached"}): its name is close to the card's`);
  if (f.window.length) {
    const list = f.window.slice(0, 6).map((c) => `${short(c.sha)} ${c.subject.slice(0, 90)}`).join("; ");
    leads.push(`${f.window.length} commit(s) on ${f.defaultBranch ?? "the default branch"} between the card's start and its review (${list}${f.window.length > 6 ? "; …" : ""}): the work may be merged already`);
  }
  evidence.push(`${f.refs.length} branch(es) and ${trees.length} worktree(s) compared with the card's id and title; ${f.window.length} commit(s) on the default branch in its time`);
  return { confidence: leads.length ? "maybe" : "none", evidence, leads };
}

/** What the thread's brief says of that work (thread.ts threadBrief). */
export function priorText(card: Pick<Card, "review">, w: PriorWork): string {
  const review = (card.review ?? "").trim().split("\n").map((l) => `> ${l}`).join("\n");
  const head = `This card was done once already, by an old project orchestrator, and the person sent it back from Review. Its review then said:\n${review}\n\n`;
  if (w.confidence === "sure" && w.merged) {
    const where = w.base ? `the local ${w.base} (not in origin yet), which your worktree starts from` : `${w.merged.into}, which your worktree's base contains`;
    const named = w.branch && w.branch !== w.base && w.branch !== w.merged.into ? ` (branch ${w.branch})` : "";
    return head + `That work${named} is already in ${where} (${short(w.merged.sha)}). Build on it: do what the person still asks, don't redo it.`;
  }
  if (w.confidence === "sure" && w.branch) {
    const tree = w.worktree ? ` Its old worktree is still at ${w.worktree}: look there first for changes never committed.` : "";
    return head + `That work is on branch ${w.branch}. Your worktree starts from it, on a branch of your own: continue that work, don't redo it.${tree}`;
  }
  const leads = w.leads.length
    ? `Leads:\n${w.leads.map((l) => `- ${l}`).join("\n")}`
    : `No lead was found (${w.evidence.join("; ")}). Look in git log --all, git branch -a, git worktree list, and the review's own words.`;
  return head + `A previous work may exist, but its branch wasn't found for sure: look for it before you redo anything.\n${leads}`;
}

const git = (cwd: string, args: string[]) => run("git", ["--no-optional-locks", "-C", cwd, ...args], { timeout: 20_000 });
const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
const sec = (ms: number) => `@${Math.floor(ms / 1000)}`;
const none = Promise.resolve({ code: 0, stdout: "", stderr: "" });

/** Pi's folder for a session's cwd: --Users-me-repo--. */
export const piSessionDir = (cwd: string) => `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;

/**
 * What git and Pi's sessions know of the card's project, read-only (git --no-optional-locks, no
 * fetch). A session is read when it ran in the project's folder or under it during the card's
 * time: at most maxFiles of them, the ones started closest to the card, each under maxBytes.
 */
export async function gatherPrior(
  card: Pick<Card, "id" | "reviewed" | "startedAt">, project: Project | null,
  o: { sessions?: string; home?: string; now?: number; maxFiles?: number; maxBytes?: number } = {},
): Promise<PriorFacts> {
  const f = noFacts();
  const from = card.reviewed?.startedAt ?? card.startedAt ?? null;
  const to = card.reviewed?.at ?? o.now ?? Date.now();
  if (!project) return f;
  await gatherGit(project, from, to, f);
  await gatherSessions(card.id, project.root, from, to, f, o);
  return f;
}

async function gatherGit(project: Project, from: number | null, to: number, f: PriorFacts) {
  let common: string;
  try { common = JSON.parse(project.key)[1]; } catch { f.errors.push(`the project key ${project.key}`); return; }
  const bare = (await git(common, ["rev-parse", "--is-bare-repository"])).stdout.trim() === "true";
  const main = bare ? common : common.replace(/\/\.git$/, "");
  f.main = main;
  const list = await git(main, ["worktree", "list", "--porcelain"]);
  if (list.code !== 0) { f.errors.push(`git worktree list in ${main}: ${list.stderr.slice(0, 160)}`); return; }
  f.worktrees = list.stdout.split(/\n\n+/).map((b) => {
    const ls = b.split("\n");
    return { path: ls.find((l) => l.startsWith("worktree "))?.slice(9) ?? "", bare: ls.includes("bare"), branch: ls.find((l) => l.startsWith("branch "))?.slice(18) ?? null };
  }).filter((t) => t.path);
  f.defaultBranch = (await git(main, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() || null;
  f.origin = (await git(main, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])).stdout.trim() || null;
  const def = f.defaultBranch ?? "HEAD";
  const [refs, inDef, inOrig] = await Promise.all([
    git(main, ["for-each-ref", "refs/heads", "--format=%(refname:short)%09%(objectname)"]),
    git(main, ["branch", "--format=%(refname:short)", "--merged", def]),
    f.origin ? git(main, ["branch", "--format=%(refname:short)", "--merged", f.origin]) : none,
  ]);
  if (refs.code !== 0) f.errors.push(`git for-each-ref: ${refs.stderr.slice(0, 160)}`);
  const d = new Set(lines(inDef.stdout)), o = new Set(lines(inOrig.stdout));
  f.refs = lines(refs.stdout).map((l) => { const [name, sha] = l.split("\t"); return { name, sha, inDefault: d.has(name), inOrigin: o.has(name) }; });
  if (from === null) { f.errors.push("the card's start time (none recorded)"); return; }
  // The window goes by author date: a rebase or a signature after the review moves the committer's.
  const fields = "--format=%H%x09%at%x09%s";
  const [merges, window, originShas] = await Promise.all([
    git(main, ["log", def, "--merges", "--max-count=500", `--since=${sec(from)}`, fields]),
    git(main, ["log", def, "--no-merges", "--max-count=2000", `--since=${sec(from)}`, fields]),
    f.origin ? git(main, ["rev-list", "--max-count=20000", `--since=${sec(from - 86_400_000)}`, f.origin]) : none,
  ]);
  const inOrigin = new Set(lines(originShas.stdout));
  const commits = (s: string) => lines(s).map((l) => { const [sha, ct, ...rest] = l.split("\t"); return { sha, date: Number(ct) * 1000, subject: rest.join("\t"), inOrigin: inOrigin.has(sha) }; });
  f.merges = commits(merges.stdout);
  f.window = commits(window.stdout).filter((c) => c.date >= from - 1000 && c.date <= to + 1000);
}

async function gatherSessions(id: string, root: string, from: number | null, to: number, f: PriorFacts, o: { sessions?: string; home?: string; maxFiles?: number; maxBytes?: number }) {
  const dir = o.sessions ?? `${o.home ?? homedir()}/.pi/agent/sessions`;
  const own = piSessionDir(root.replace(/\/+$/, ""));
  let dirs: string[];
  try { dirs = (await readdir(dir)).filter((d) => d === own || d.startsWith(`${own.slice(0, -2)}-`)); } catch { return; }
  const picked: { path: string; file: string; created: number }[] = [];
  for (const d of dirs) {
    let files: string[];
    try { files = await readdir(`${dir}/${d}`); } catch { continue; }
    for (const file of files) {
      const m = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z_.*\.jsonl$/.exec(file);
      if (!m) continue;
      const created = Date.parse(`${m[1]}:${m[2]}:${m[3]}.${m[4]}Z`);
      if (created > to) continue;
      const path = `${dir}/${d}/${file}`;
      if (from !== null) { try { if ((await stat(path)).mtimeMs < from) continue; } catch { continue; } }
      picked.push({ path, file: `${d}/${file}`, created });
    }
  }
  const at = from ?? to;
  picked.sort((a, b) => Math.abs(a.created - at) - Math.abs(b.created - at));
  const maxFiles = o.maxFiles ?? 30, maxBytes = o.maxBytes ?? 64 << 20;
  if (picked.length > maxFiles) f.errors.push(`${picked.length - maxFiles} more session(s): only the ${maxFiles} started closest to the card are read`);
  const workerDir = new RegExp(`/${id}-[^/]*$`);
  for (const p of picked.slice(0, maxFiles)) {
    try {
      if ((await stat(p.path)).size > maxBytes) { f.errors.push(`the session ${p.file} (over ${maxBytes >> 20} MB)`); continue; }
      const text = await readFile(p.path, "utf8");
      const nl = text.indexOf("\n");
      let cwd: string | null = null;
      try { cwd = JSON.parse(nl < 0 ? text : text.slice(0, nl)).cwd ?? null; } catch { /* no header */ }
      const seg = cardSegment(id, text);
      if (seg || (cwd && workerDir.test(cwd))) f.sessions.push({ file: p.file, cwd, text: seg });
    } catch (e) { f.errors.push(`the session ${p.file}: ${(e as Error).message.slice(0, 100)}`); }
  }
}
