// Which To-do cards start now (thread.activate): those whose requirements are all met. There is
// no limit on how many run (A10): free RAM and exclusive resources are the guards. Backlog never
// starts on its own; a card dragged to In progress starts whatever its requirements say.
import type { Card, OrchestratorStatus, Requirement, RequirementKind, Settings } from "./types.ts";

export interface SchedulerContext {
  now: number;
  settings: Settings;
  cards: Card[];
  /** Free RAM in GB, null when it couldn't be read (then RAM never blocks). */
  freeRamGB: number | null;
  orchestratorStatus: (project: string) => OrchestratorStatus;
}

/**
 * A mechanical check: the card's requirements of one kind and, for each, why it isn't met (null:
 * met). `running`: in-progress cards, including those started earlier in this pass.
 */
export interface Check {
  kind: RequirementKind;
  check: (card: Card, ctx: SchedulerContext, running: Card[]) => { what: string; unmet: string | null }[];
}

const gb = (n: number) => `${Math.round(n * 10) / 10} GB`;

export const CHECKS: Check[] = [
  {
    kind: "project",
    // A thread without a project lives in ~/.herdr/threads/<slug>.
    check: (c) => (c.launch === "thread" ? [] : [{ what: "a project", unmet: c.project ? null : "no project picked" }]),
  },
  {
    // The project orchestrators' one-at-a-time, only for old cards still sent to them (a new card
    // is a thread since E19), until E25 removes that path. Threads neither wait for it nor keep it busy.
    kind: "orchestrator",
    check: (c, ctx, running) => {
      if (!c.project || c.launch === "thread") return [];
      const other = running.find((r) => r.project === c.project && r.launch !== "thread");
      if (other) return [{ what: "its project's orchestrator free", unmet: `orchestrator busy with ${other.id}` }];
      const status = ctx.orchestratorStatus(c.project);
      return [{ what: "its project's orchestrator free", unmet: status === "working" || status === "blocked" || status === "error" ? `orchestrator is ${status}` : null }];
    },
  },
  {
    kind: "ram",
    check: (c, ctx, running) => {
      const need = ctx.settings.minFreeRamGB + (c.factors?.ramGB ?? 0);
      if (ctx.freeRamGB === null) return [{ what: `${gb(need)} free`, unmet: null }];
      // Cards started in this pass haven't taken their RAM yet: count it now.
      const reserved = running.filter((r) => r.startedAt === ctx.now).reduce((n, r) => n + (r.factors?.ramGB ?? 0), 0);
      const free = ctx.freeRamGB - reserved;
      return [{ what: `${gb(need)} free`, unmet: free < need ? `RAM: ${gb(free)} free, needs ${gb(need)}` : null }];
    },
  },
  {
    kind: "exclusive",
    check: (c, _ctx, running) => (c.factors?.exclusive ?? []).map((res) => {
      const holder = running.find((r) => r.factors?.exclusive.includes(res) || r.claims?.includes(res));
      return { what: res, unmet: holder ? `${res} held by ${holder.id}` : null };
    }),
  },
  {
    // "after @thread": another card done first.
    kind: "after",
    check: (c, ctx) => (c.factors?.after ?? []).map((id) => {
      const other = ctx.cards.find((x) => x.id === id);
      return { what: id, unmet: !other ? `after ${id}: no such card` : other.column === "done" ? null : `after ${id}: it is ${other.column.replace("_", " ")}` };
    }),
  },
];

/** The card's conditions in words, with what the judge last said of each (unchecked until then). */
export function judged(card: Card): Requirement[] {
  return (card.factors?.when ?? []).map((what) =>
    card.requirements?.find((r) => r.kind === "judged" && r.what === what) ?? { kind: "judged", what, state: "unchecked", reason: null, at: null });
}

/** Why a requirement holds its card back, in the words the card shows. */
export function why(r: Requirement): string {
  if (r.kind !== "judged") return r.reason ?? r.what;
  if (r.state === "judging") return `judging: ${r.what}`;
  if (r.state === "unchecked") return `not judged yet: ${r.what}`;
  return `${r.what}: ${r.reason ?? "not met"}`;
}

export function orderTodo(cards: Card[]): Card[] {
  return cards.filter((c) => c.column === "todo").sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
}

export function plan(ctx: SchedulerContext, checks: Check[] = CHECKS) {
  const start: Card[] = [];
  const waiting = new Map<string, string[]>();
  const requirements = new Map<string, Requirement[]>();
  const running = ctx.cards.filter((c) => c.column === "in_progress");
  // Started cards count toward the RAM and resources of the rest of the pass.
  const view: SchedulerContext = { ...ctx, cards: ctx.cards.map((c) => ({ ...c })) };
  for (const card of orderTodo(ctx.cards)) {
    // Mechanical ones carry no time: they are rechecked at every pass, and a card that doesn't
    // change stays unchanged in the store.
    const reqs: Requirement[] = checks.flatMap((k) => k.check(card, view, running).map((r) => ({
      kind: k.kind, what: r.what, state: r.unmet ? "unmet" as const : "met" as const, reason: r.unmet, at: null,
    })));
    reqs.push(...judged(card));
    requirements.set(card.id, reqs);
    const reasons = reqs.filter((r) => r.state !== "met").map(why);
    if (reasons.length) { waiting.set(card.id, reasons); continue; }
    start.push(card);
    const started = { ...card, column: "in_progress" as const, startedAt: ctx.now };
    running.push(started);
    view.cards = view.cards.map((c) => (c.id === card.id ? started : c));
  }
  return { start, waiting, requirements };
}
