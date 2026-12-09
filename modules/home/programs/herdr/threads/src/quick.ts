// Quick-threads (E23): a thread with no project, started at once, cleared after three days of
// silence unless kept. The clearing is the first code that acts on its own, so what it may touch
// is decided here, in one pure function the tests pin down.
import type { Card, QuickThread } from "./types.ts";

export const QUICK_TTL_MS = 3 * 24 * 3600 * 1000;

/** hc's statuses of a Pi that isn't working or asking: its turn is over. */
export const answeredStatus = (status: string | null | undefined) => status === "idle" || status === "done";

export const newQuick = (): QuickThread => ({ kept: false, answeredAt: null, clearedAt: null });

/** A card's first line as its title, for a prompt that has none of its own. */
export function quickTitle(prompt: string): string {
  const first = prompt.trim().split("\n")[0]!.replace(/\s+/g, " ");
  return first.length > 80 ? `${first.slice(0, 79)}…` : first;
}

/**
 * Whether the registry may clear this card now (quick.clear). Only a card that is explicitly a
 * quick-thread, still running its conversation (in progress), not kept, not cleared already, and
 * answered for at least the ttl. Everything else, every card from before E23 above all, is out.
 */
export function clearable(c: Pick<Card, "quick" | "column">, now: number, ttl = QUICK_TTL_MS): boolean {
  const q = c.quick;
  return Boolean(q) && typeof q === "object" && q!.kept === false && q!.clearedAt === null
    && c.column === "in_progress" && typeof q!.answeredAt === "number" && now - q!.answeredAt >= ttl;
}
