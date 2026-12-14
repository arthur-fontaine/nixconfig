// my-threads's figures, apart from the view so `node --test` runs them: nix joins this file
// into main.js (without `export`), after _lib's folder.js and attention.js and my-card's
// model.js (byColumn), whose imports it drops.
import { byColumn } from "../_lib/cards.js";
import { attentionList } from "../_lib/attention.js";
import { folderOf, folderRepoRoot } from "../_lib/folder.js";

// The status bar (A15): In progress, Need you, Review, then the board's order.
export const THREAD_STATUSES = [
  { id: "in_progress", name: "In progress" },
  { id: "need_you", name: "Need you" },
  { id: "review", name: "Review" },
  { id: "up_next", name: "Up next" },
  { id: "backlog", name: "Backlog" },
  { id: "no_project", name: "No project" },
  { id: "done", name: "Done" },
  { id: "idle", name: "Idle" },
];
// The status bar's segments on one line (A19), in pixels: each as wide as its words (12 px text,
// counted generously, since nothing here can measure text), plus its padding, the count, and
// the 2 px gap after it; when they all fit in `inside`, the spare width shared out in
// proportion, so the bar ends flush with the track. [[name, count]] -> widths.
// Per character, at the picked segment's medium weight; and slack for the widest letters.
const THREAD_CHAR = 7, THREAD_SLACK = 6;
export function threadBarWidths(segments, inside) {
  const widths = segments.map(([name, count], i) => 8 + 5 + THREAD_SLACK + THREAD_CHAR * (String(name).length + String(count).length) + (i < segments.length - 1 ? 2 : 0));
  const total = widths.reduce((a, b) => a + b, 0);
  if (!(inside > total)) return widths;
  // Whole pixels, the last taking what rounding left, so the sum is exactly `inside`.
  const out = widths.map((w) => Math.floor((w * inside) / total));
  out[out.length - 1] += inside - out.reduce((a, b) => a + b, 0);
  return out;
}

// A card's column, as a status of the bar (O9): To-do is Up next.
const THREAD_CARD_STATUS = { in_progress: "in_progress", review: "review", todo: "up_next", backlog: "backlog", done: "done" };

// A pane running an agent (Pi, Claude Code...): a session. Terminals and mod panes aren't (O12).
export const threadIsAgent = (p) => Boolean(p?.terminal && !p.mod && (p.app || p.program?.agent));

const threadInside = (p, dir) => {
  const a = String(p ?? "").replace(/\/+$/, ""), b = String(dir).replace(/\/+$/, "");
  return a === b || a.startsWith(b + "/");
};
export const threadDispatcherDir = (home) => `${home}/.herdr/dispatcher`;
// The dispatcher's session (O11) is the Dispatcher row, not a row of the list.
export const threadIsDispatcher = (cwd, home) => threadInside(cwd, threadDispatcherDir(home));

// The Dispatcher row's click: its Pi session if one runs, else Pi in the space on its folder, else a
// space for it. Herdr's own commands, run in order.
export function threadDispatcherCommands({ spaces, panes, home }) {
  const dir = threadDispatcherDir(home);
  // Pi in the dispatcher's role (E18, A23): Sonnet at low effort, no edit nor write.
  const argv = ["pi", "--role", "dispatcher", "--name", "dispatcher"];
  const pane = panes.find((p) => threadIsAgent(p) && threadIsDispatcher(p.cwd, home));
  const spaceOf = (tab) => spaces.find((s) => (s.tabs ?? []).some((t) => t.id === tab));
  if (pane && spaceOf(pane.tab)) return [["space.select", { id: spaceOf(pane.tab).id }], ["tab.select", { id: pane.tab }], ["pane.focus", { pane: pane.pane }]];
  const space = spaces.find((s) => !s.machine && String(s.folder ?? "").replace(/\/+$/, "") === dir);
  if (space) return [["space.select", { id: space.id }], ["tab.new", { space: space.id, name: "Dispatcher", folder: dir, argv }]];
  return [["space.new", { name: "Dispatcher", folder: dir, tab: "Dispatcher", argv, machine: "" }]];
}

// A card's folder: its project's repo (a key `[machine, common dir]`), null without one.
export function threadCardFolder(card) {
  try { return card.project ? folderRepoRoot(JSON.parse(card.project)[1]) : null; } catch { return null; }
}

// Sessions started by another shown session (hc's parent) are its child rows, not rows of their own.
export function threadTopSessions(sessions, terminals) {
  const shown = new Set(sessions.map((s) => s.address));
  const parent = new Map(terminals.map((x) => [x.address, x.parent]));
  return sessions.filter((s) => !shown.has(parent.get(s.address)));
}

// A session's workers: the live terminals it started with hc.
export const threadWorkers = (terminals, address) => terminals.filter((x) => x.state === "live" && x.parent === address);

// A command Pi runs with bash's `background: true` (its background-tools extension), not an agent.
export const threadIsCommand = (x) => Array.isArray(x?.argv) && x.argv[0] === "/usr/bin/env" && x.argv[1] === "PI_SHELL_ENV=background";

// A worker row's state mark: an agent's own report; a background command reports none, and a
// live one is running.
export const threadWorkerStatus = (x) => (threadIsCommand(x) ? "working" : ["working", "blocked", "done"].includes(x.status) ? x.status : null);

// The worktree a folder is in: the deepest one holding it (worktrees nest: a bare clone's
// container holds its linked worktrees). worktrees: [{ on, path }]; null when none does.
export function threadWorktreeOf(worktrees, on, dir) {
  let best = null;
  for (const w of worktrees) if ((w.on ?? null) === (on ?? null) && threadInside(dir, w.path) && (!best || w.path.length > best.path.length)) best = w;
  return best;
}

// The worktrees of `git worktree list --porcelain`: [{ path, branch }], bare and prunable ones
// left out (nothing to open there), branch "" when detached.
export function threadParseWorktrees(out) {
  const list = [];
  for (const block of String(out ?? "").split(/\n\n+/)) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path || lines.some((l) => l === "bare" || l.startsWith("prunable"))) continue;
    list.push({ path, branch: lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? "" });
  }
  return list;
}

// `git for-each-ref --format='%(refname:short) %(committerdate:unix)' refs/heads`: { branch: date }.
export function threadParseBranchDates(out) {
  const dates = {};
  for (const line of String(out ?? "").split("\n")) {
    const m = /^(\S+) (\d+)$/.exec(line.trim());
    if (m) dates[m[1]] = Number(m[2]);
  }
  return dates;
}

// Idle (A20): what no agent session runs in, so it stays reachable. spaces: [{ id, name, on,
// place, folder, branch, active }] (place: where its first terminal is); worktrees: [{ on, path,
// branch, folder }] of the repos open; sessions: [{ space, on, cwd }]. Every space without a session
// (the dispatcher's aside), then every worktree with neither a session nor a space in it; the
// most recent activity first. A worktree's date is `at` (its branch's last commit, or HEAD's when
// detached); a space has no terminal date to read (hc ls has none), so it takes its worktree's.
// Rows with no date go last, each group in the order it came.
export function threadIdle({ spaces, worktrees, sessions, home }) {
  const busySpace = new Set(sessions.map((s) => s.space).filter(Boolean));
  const rows = [];
  const base = (p) => String(p ?? "").replace(/\/+$/, "").split("/").pop() || "/";
  for (const s of spaces) {
    if (busySpace.has(s.id) || (s.place && threadIsDispatcher(s.place, home))) continue;
    rows.push({ kind: "idle", key: `space:${s.id}`, at: (s.place && threadWorktreeOf(worktrees, s.on ?? null, s.place)?.at) ?? null, title: s.name || base(s.place), path: s.place, on: s.on ?? null, space: s.id, active: Boolean(s.active), folder: s.folder ?? null, branch: s.branch || null });
  }
  const taken = (on, dir) => dir && threadWorktreeOf(worktrees, on, dir);
  const used = new Set([...sessions.map((s) => taken(s.on, s.cwd)), ...spaces.map((s) => taken(s.on, s.place))].filter(Boolean));
  for (const w of worktrees) {
    if (used.has(w)) continue;
    rows.push({ kind: "idle", key: `worktree:${w.on ?? ""}:${w.path}`, at: w.at ?? null, title: base(w.path), path: w.path, on: w.on ?? null, space: null, active: false, folder: w.folder ?? null, branch: w.branch || null });
  }
  // Array.prototype.sort is stable: equal dates keep the order above.
  return rows.sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity) || 0);
}

// An Idle row's click: its space as it was left; without one, a space on the worktree with Pi
// in it, as the old tree's + on a worktree started it (my-launcher: space.new with tab and argv).
export function threadIdleCommands(row) {
  if (row.space) return [["space.select", { id: row.space }]];
  return [["space.new", { folder: row.path, machine: row.on ?? "", tab: "Pi", argv: ["pi"] }]];
}

// Rows by status (O8, O9): one row per thread. sessions: live agent sessions in the window's
// order ({ address, status, seq, workers, ... }); cards: the daemon's; proposals: its too.
// A card's thread.terminal is its Pi's address: that session is the card's row, under the card's
// column, with the card's title and branch and the session's state, click and workers. A
// session no card owns stays under In progress (reversible: it'd be unreachable otherwise), and
// a card whose Pi is gone is a plain card row. Need you is jump's list, plus the cards and
// proposals that wait for you.
// A proposal's decision in words (I1): its card's id once accepted.
export const threadProposalDecision = (p) => p.state === "accepted" && p.card ? `→ ${p.card}` : p.state;
// The overrides a proposal allows: from judging both (I2), else the other one.
export const threadProposalGestures = (state) => state === "judging" ? ["accept", "dismiss"] : state === "accepted" ? ["dismiss"] : ["accept"];
// "proposal:<pid>:<accept|dismiss>", by script: the override it asks for.
export function threadProposalCommand(command) {
  const m = /^proposal:([^:]+):(accept|dismiss)$/.exec(command);
  return m ? { id: m[1], to: m[2] === "accept" ? "accepted" : "dismissed" } : null;
}

// The gestures a card's column allows (E21), the two a row has room for: id, tip, icon, the
// column it moves the card to. Review is reached by the thread, never by a gesture.
const THREAD_GESTURE = {
  start: { tip: "Start", icon: "play", to: "in_progress" },
  backlog: { tip: "To backlog", icon: "archive", to: "backlog" },
  upnext: { tip: "To Up next", icon: "arrow-up", to: "todo" },
  stop: { tip: "Stop", icon: "square", to: "backlog" },
  back: { tip: "Send back", icon: "undo-2", to: "todo" },
  done: { tip: "Done", icon: "check", to: "done" },
  reopen: { tip: "Reopen", icon: "rotate-ccw", to: "todo" },
};
const THREAD_GESTURES = { todo: ["start", "backlog"], backlog: ["start", "upnext"], in_progress: ["stop"], review: ["back", "done"], done: ["reopen"] };
export const threadCardGestures = (column) => (THREAD_GESTURES[column] ?? []).map((id) => ({ id, ...THREAD_GESTURE[id] }));
// A card row's click: an In progress thread with a session is resumed in its tab (the daemon's
// open: shown if its Pi runs, else its session reopened after a restart); others open their dialog.
export const threadCardOpens = (c) => c?.column === "in_progress" && c.launch === "thread" && Boolean(c.thread?.session);
// "card:<id>:<column>", by script: the move a gesture makes.
export function threadCardCommand(command) {
  const m = /^card:([^:]+):(backlog|todo|in_progress|review|done)$/.exec(command);
  return m ? { id: m[1], column: m[2] } : null;
}

// A quick-thread (E23) is a card with a quick object (no project, no worktree). Its state, as
// model.json names them: cleared and moved leave the sidebar; the others are one of these words.
export const threadIsQuick = (c) => Boolean(c?.quick) && typeof c.quick === "object";
export function threadQuickState(c) {
  const q = c.quick;
  if (q.clearedAt) return "cleared";
  if (c.needsYou) return "needs you";
  if (q.answeredAt === null || q.answeredAt === undefined) return "running";
  return q.kept ? "kept" : "answered";
}
// Keep: the one gesture a quick-thread has, once it has answered and isn't kept.
export const threadQuickGestures = (c) => (threadQuickState(c) === "answered" ? [{ id: "keep", tip: "Keep: never clear this thread", icon: "pin" }] : []);
// "quick:keep:<id>", by script: what the Keep gesture does.
export function threadQuickCommand(command) {
  const m = /^quick:keep:([^:]+)$/.exec(command);
  return m ? { id: m[1] } : null;
}
// "No project": the quick-threads not cleared, newest first.
const threadQuickCards = (cards) => (cards ?? []).filter((c) => threadIsQuick(c) && !c.quick.clearedAt).sort((a, b) => b.createdAt - a.createdAt);

export function threadBuckets(sessions, cards, idle = [], proposals = []) {
  const out = Object.fromEntries(THREAD_STATUSES.map((s) => [s.id, []]));
  const byAddress = new Map(sessions.map((s) => [s.address, s]));
  const owned = new Set();
  const kids = new Map();
  for (const p of proposals ?? []) kids.set(p.parent, [...(kids.get(p.parent) ?? []), p]);
  const cardRow = (card) => {
    const folder = threadCardFolder(card);
    const s = card.thread?.terminal ? byAddress.get(card.thread.terminal) : null;
    if (!s) return { kind: "card", card, folder, proposals: kids.get(card.id) ?? [], line: card.column === "in_progress" ? card.line || null : null };
    owned.add(s.address);
    return { kind: "session", ...s, card, proposals: kids.get(card.id) ?? [], title: card.title, folder: threadIsQuick(card) ? null : folder ?? s.folder ?? (card.thread.folder ? folderOf({ cwd: card.thread.folder }) : null),
      branch: threadIsQuick(card) ? null : card.thread.branch || s.branch || null, line: card.column === "in_progress" ? card.line || null : null };
  };
  const col = byColumn((cards ?? []).filter((c) => !threadIsQuick(c)));
  const rows = {};
  for (const [column, id] of Object.entries(THREAD_CARD_STATUS)) rows[id] = col[column].map(cardRow);
  rows.no_project = threadQuickCards(cards).map(cardRow);
  const joined = new Map([...Object.values(rows).flat()].filter((r) => r.kind === "session").map((r) => [r.address, r]));
  out.in_progress.push(...sessions.filter((s) => !owned.has(s.address)).map((s) => ({ kind: "session", ...s })));
  for (const [id, list] of Object.entries(rows)) out[id].push(...list);
  const listed = new Set();
  for (const s of attentionList(sessions)) {
    listed.add(s.address);
    out.need_you.push(joined.get(s.address) ?? { kind: "session", ...s });
  }
  // A thread that waits for you, or whose proposal does (O8): once, its proposals under it.
  const known = new Set();
  for (const r of Object.values(rows).flat()) {
    known.add(r.card.id);
    const waits = r.card.needsYou || r.proposals.some((p) => p.needsYou);
    if (waits && !(r.kind === "session" && listed.has(r.address))) out.need_you.push(r);
  }
  // A proposal whose thread isn't in any column stays alone.
  for (const p of proposals ?? []) if (p.needsYou && !known.has(p.parent)) out.need_you.push({ kind: "proposal", proposal: p });
  out.idle.push(...idle);
  return out;
}

// Focus in a family (A22): the focused row is "on", its parent and its children "near" (a lighter
// focus): a focused session lights its workers, a focused worker its session only (not the other
// workers). Every other row null. address -> state.
export function threadFocus(session, workers, focused) {
  const out = new Map([session, ...workers].map((a) => [a, null]));
  if (focused === session) for (const a of out.keys()) out.set(a, a === session ? "on" : "near");
  else if (focused && workers.includes(focused)) { out.set(focused, "on"); out.set(session, "near"); }
  return out;
}

// A row's second line (A18): its folder's label, then its worktree's branch, on one line so a row
// keeps one line of secondary text. Either may be missing (outside git, detached, a card).
export const threadSubLabel = (label, branch) => [label, branch].filter(Boolean).join(" · ");

// Whether a row is kept by the filter (lowercase): its title, its folder's label, its branch, or its workers' names.
export function threadMatches(row, label, filter) {
  if (!filter) return true;
  const texts = [row.kind === "card" ? row.card.title : row.title, label, row.branch, ...(row.workers ?? []).map((w) => w.name)];
  return texts.some((x) => String(x ?? "").toLowerCase().includes(filter));
}
