// What nix-kanban's board and nix-sidebar's thread list both read of a card and of the
// daemon: its columns, why a card waits, its age, the daemon's address and the pairing codes.
// Joined into both mods' main.js (without `export`).

export const API = "http://127.0.0.1:7742/api";

// icon: one of nix-head's icons, the same wherever the column shows. As Linear and GitHub
// Projects: a circle that fills as the work goes, dashed while it's only an idea.
export const COLUMNS = [
  { id: "backlog", name: "Backlog", icon: "circle-dashed" },
  { id: "todo", name: "To-do", icon: "circle" },
  { id: "in_progress", name: "In progress", icon: "circle-half" },
  { id: "review", name: "Review", icon: "circle-three-quarters" },
  { id: "done", name: "Done", icon: "circle-check-filled" },
];
/** A scheduler reason, in the words the sidebar and the board both show. */
export function shortReason(w) {
  if (w === "no project picked") return "needs a project";
  if (/^RAM:/.test(w)) return "waiting: RAM";
  if (/^orchestrator /.test(w)) return "orchestrator busy";
  if (/^token budget/.test(w)) return "waiting: budget";
  const after = /^after (k\d+):/.exec(w);
  if (after) return `waiting: ${after[1]}`;
  if (/^(judging|not judged yet): /.test(w)) return "being judged";
  const held = /^(.+) held by /.exec(w);
  if (held) return `waiting: ${held[1]}`;
  return `waiting: ${w}`;
}

/** A To-do card's line: the scheduler's first reason, short (all of them go in the tooltip). */
export const waitLabel = (card) => (card.waiting?.[0] ? shortReason(card.waiting[0]) : "next");

export function ago(ms, now = Date.now()) {
  const m = Math.floor((now - ms) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

/** Cards by column, each column in the order it is worked: To-do as the scheduler picks. */
export function byColumn(cards) {
  const out = Object.fromEntries(COLUMNS.map((c) => [c.id, []]));
  for (const c of cards) (out[c.column] ?? out.backlog).push(c);
  out.todo.sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
  out.backlog.sort((a, b) => b.priority - a.priority || b.createdAt - a.createdAt);
  for (const k of ["in_progress", "review", "done"]) out[k].sort((a, b) => b.movedAt - a.movedAt);
  return out;
}

/** Pairing codes still valid, newest first. */
export function livePending(pending, now = Date.now()) {
  return (pending ?? []).filter((p) => p.expiresAt > now).sort((a, b) => b.expiresAt - a.expiresAt);
}

/** "642 991": a code read aloud in two halves. */
export const spacedCode = (code) => `${code.slice(0, 3)} ${code.slice(3)}`;

/** The daemon's API: the launchd one, or a test daemon's port (a `port` prop). */
export function apiBase(port) {
  const n = Number(port);
  return Number.isInteger(n) && n > 0 && n < 65536 ? `http://127.0.0.1:${n}/api` : API;
}
