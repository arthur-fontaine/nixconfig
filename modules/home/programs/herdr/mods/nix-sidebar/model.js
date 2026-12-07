// nix-sidebar's figures, apart from the view so `node --test` runs them: nix joins this file
// into main.js (without `export`), after _lib's folder.js and attention.js and nix-kanban's
// model.js (byColumn), whose imports it drops.
import { byColumn } from "../nix-kanban/model.js";
import { attentionList } from "../_lib/attention.js";
import { folderRepoRoot } from "../_lib/folder.js";

// The status bar (A15): In progress, Need you, Review, then the board's order.
export const THREAD_STATUSES = [
  { id: "in_progress", name: "In progress" },
  { id: "need_you", name: "Need you" },
  { id: "review", name: "Review" },
  { id: "up_next", name: "Up next" },
  { id: "backlog", name: "Backlog" },
  { id: "done", name: "Done" },
];
// The status bar's segments on one line (A19), in pixels: each as wide as its words (12 px text,
// counted generously, since nothing here can measure text), plus its padding, the count, and
// the 2 px gap after it; when they all fit in `inside`, the spare width shared out in
// proportion, so the bar ends flush with the track. [[name, count]] -> widths.
// Per character, at the picked segment's medium weight; and slack for the widest letters.
const THREAD_CHAR = 7.5, THREAD_SLACK = 6;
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
export const threadHomeDir = (home) => `${home}/.herdr/home`;
// The home page's session (O11) is the Herdr row, not a row of the list.
export const threadIsHome = (cwd, home) => threadInside(cwd, threadHomeDir(home));

// The Herdr row's click: its Pi session if one runs, else Pi in the space on its folder, else a
// space for it. Herdr's own commands, run in order.
export function threadHomeCommands({ spaces, panes, home }) {
  const dir = threadHomeDir(home);
  const argv = ["pi", "--name", "Herdr"];
  const pane = panes.find((p) => threadIsAgent(p) && threadIsHome(p.cwd, home));
  const spaceOf = (tab) => spaces.find((s) => (s.tabs ?? []).some((t) => t.id === tab));
  if (pane && spaceOf(pane.tab)) return [["space.select", { id: spaceOf(pane.tab).id }], ["tab.select", { id: pane.tab }], ["pane.focus", { pane: pane.pane }]];
  const space = spaces.find((s) => !s.machine && String(s.folder ?? "").replace(/\/+$/, "") === dir);
  if (space) return [["space.select", { id: space.id }], ["tab.new", { space: space.id, name: "Herdr", folder: dir, argv }]];
  return [["space.new", { name: "Herdr", folder: dir, tab: "Herdr", argv, machine: "" }]];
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

// Rows by status (O8, O9). sessions: live agent sessions in the window's order ({ address,
// status, seq, ... }); cards: the daemon's. In progress is every session (one that needs you
// keeps its place there) and the cards In progress; Need you is jump's list; the rest are cards.
export function threadBuckets(sessions, cards) {
  const out = Object.fromEntries(THREAD_STATUSES.map((s) => [s.id, []]));
  const session = (s) => ({ kind: "session", ...s });
  out.in_progress.push(...sessions.map(session));
  out.need_you.push(...attentionList(sessions).map(session));
  const col = byColumn(cards ?? []);
  for (const [column, id] of Object.entries(THREAD_CARD_STATUS)) out[id].push(...col[column].map((card) => ({ kind: "card", card, folder: threadCardFolder(card) })));
  return out;
}

// Focus in a family (A22): a session and the workers under it. The focused one is "on"; the
// rest of its family "near" (a lighter focus); every other row null. address -> state.
export function threadFocus(session, workers, focused) {
  const family = [session, ...workers];
  const out = new Map(family.map((a) => [a, null]));
  if (!focused || !family.includes(focused)) return out;
  for (const a of family) out.set(a, a === focused ? "on" : "near");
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
