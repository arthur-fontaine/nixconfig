// nix-kanban's figures, apart from the view so `node --test` runs them: nix joins this
// file into main.js (without `export`).

import { COLUMNS, byColumn, shortReason } from "../_lib/cards.js";

export const PRIORITIES = ["Low", "Normal", "High", "Urgent"];

/** Every reason a To-do card waits, short and once each, for the board's card. */
export const waitLabels = (card) => [...new Set((card.waiting ?? []).map(shortReason))];

/** A review summary's first line, for a card that has room for one. */
export const firstLine = (text) => (text ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";

// Each column's tint, as Linear's: the waiting ones grey, In progress amber, Review green,
// Done the accent. The theme's ansi yellow and green, not its working (grey) and done.
export const columnColor = (t, column) =>
  ({ backlog: t.dim, todo: t.muted, in_progress: t.ansi3, review: t.ansi2, done: t.accent })[column] ?? t.dim;

/** The sidebar's short list: what needs the person, what runs, what's next. */
export function glance(cards, limit = 6) {
  const col = byColumn(cards);
  return [...col.review, ...col.in_progress, ...col.todo].slice(0, limit);
}

export const neighbor = (column, step) => {
  const i = COLUMNS.findIndex((c) => c.id === column) + step;
  const next = COLUMNS[i]?.id ?? null;
  // Review is the thread's to reach (herdr-kanban review): arrows step over it.
  if (next === "review") return step > 0 ? "done" : "in_progress";
  return next;
};

export function projectName(projects, key) {
  return projects.find((p) => p.key === key)?.name ?? null;
}

/** What a card shows of what it needs, as set on it: "6 GB", "ios-simulator". */
export function factorChips(card) {
  const out = [];
  if (card.factors?.ramGB > 0) out.push(`${Math.round(card.factors.ramGB * 10) / 10} GB`);
  for (const x of card.factors?.exclusive ?? []) out.push(x);
  return out;
}

/** A number field's text, or null when it isn't one (kept as typed until it is). */
export function parseNumber(text, { min = 0, integer = false } = {}) {
  const s = String(text).trim().replace(/[_\s,]/g, "");
  const m = /^(\d+(?:\.\d+)?)([kKmM]?)$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]) * (m[2].toLowerCase() === "k" ? 1e3 : m[2].toLowerCase() === "m" ? 1e6 : 1);
  if (!Number.isFinite(n) || n < min) return null;
  return integer ? Math.round(n) : n;
}

/**
 * Who has the card: its thread (E19: every card starts as one), else the orchestrator an old card
 * was sent to. A thread wins over a stale orchestrator ref.
 */
export function cardAgent(c) {
  if (c.launch === "thread") return c.thread ? { terminal: c.thread.terminal, name: c.thread.slug, thread: true } : null;
  return c.orchestrator ? { ...c.orchestrator, thread: false } : null;
}

/** "900 B", "117 KB", "3.2 MB": an attachment's size. */
export function fileSize(n) {
  if (n < 1024) return `${n} B`;
  const [v, unit] = n < 1024 ** 2 ? [n / 1024, "KB"] : n < 1024 ** 3 ? [n / 1024 ** 2, "MB"] : [n / 1024 ** 3, "GB"];
  return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} ${unit}`;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|bmp|tiff?|svg)$/i;
/** Whether an attachment shows as a thumbnail (others as a chip). */
export const isImage = (a) => /^image\//.test(a.mime ?? "") || IMAGE_EXT.test(a.name ?? "");

/** The file picker's answer: one POSIX path a line. */
export const pickedPaths = (stdout) => String(stdout).split("\n").filter(Boolean);

/** As macOS names screenshots: "Pasted image 2026-11-10 at 09.05.03.png". */
export function pastedName(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `Pasted image ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} at ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}.png`;
}

// ---- What a card needs, set in its dialog ----

/** The exclusive resources the dialog offers: the daemon's types.ts KNOWN_EXCLUSIVE. */
export const KNOWN_EXCLUSIVE = ["ios-simulator", "android-emulator", "heavy-build", "browser", "docker"];
// The daemon's bound (kanban/src/store.ts).
const MAX_RAM_GB = 512;

/** The dialog's fields for what a card needs, as text and a list. */
export function factorsDraft(card) {
  return {
    ram: card.factors ? String(Math.round(card.factors.ramGB * 10) / 10) : "",
    exclusive: [...(card.factors?.exclusive ?? [])],
  };
}

/** What Save sends for the card's needs: only the fields that differ from what the dialog showed, or the first error. */
export function factorsEdits(draft, initial) {
  const body = {};
  const factors = {};
  if (draft.ram.trim() !== initial.ram) {
    const n = parseNumber(draft.ram);
    if (n === null || n > MAX_RAM_GB) return { error: `RAM: a number of GB, 0 to ${MAX_RAM_GB}.` };
    factors.ramGB = Math.round(n * 10) / 10;
  }
  const a = draft.exclusive, b = initial.exclusive;
  if (a.length !== b.length || a.some((x) => !b.includes(x))) factors.exclusive = [...a];
  if (Object.keys(factors).length) body.factors = factors;
  return { body };
}

/** A resource typed in the dialog, as the daemon takes it ("My GPU" → "my-gpu"), or null. */
export function resourceName(text) {
  const s = String(text).trim().toLowerCase().replace(/[\s_]+/g, "-").replace(/-+/g, "-");
  return s.length <= 40 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) ? s : null;
}
