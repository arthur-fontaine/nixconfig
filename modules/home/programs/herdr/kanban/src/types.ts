export const COLUMNS = ["backlog", "todo", "in_progress", "review", "done"] as const;
export type Column = (typeof COLUMNS)[number];

export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = 0 | 1 | 2 | 3;

/** What a card needs before it starts, set by hand on the card. Nothing predicts it. */
export interface Factors {
  /** RAM the work will take on top of what's running, in GB. */
  ramGB: number;
  /** Resources only one card may hold at a time: "ios-simulator", "heavy-build", ... */
  exclusive: string[];
  /** Cards that must be done first ("after @thread"), by id. */
  after: string[];
  /** Conditions in words no check can verify ("when the CI is green"): the judge's (E15). */
  when: string[];
  notes: string;
}

/**
 * One condition of a To-do card (model.json, requirement), each pass's view. Mechanical kinds
 * are checked by the registry; `judged` ones by the stateless judge. `orchestrator` and
 * `retry` belong to the cards still sent to project orchestrators, until E19.
 */
export const REQUIREMENT_KINDS = ["project", "orchestrator", "ram", "exclusive", "after", "retry", "judged"] as const;
export type RequirementKind = (typeof REQUIREMENT_KINDS)[number];
export type RequirementState = "unchecked" | "met" | "unmet" | "judging";
export interface Requirement {
  kind: RequirementKind;
  /** What it asks: "8 GB free", "ios-simulator", "k3", the words. */
  what: string;
  state: RequirementState;
  /** Why it isn't met; for a judged one, the judge's reason either way. */
  reason: string | null;
  /** When the judge last answered (judged only). */
  at: number | null;
}

/** The exclusive resources the dialog offers; any lowercase name works. */
export const KNOWN_EXCLUSIVE = ["ios-simulator", "android-emulator", "heavy-build", "browser", "docker"];

/**
 * How a card starts: as a thread of its own (E11; the only way since E19), or, for a card that
 * already had it, sent to its project's orchestrator. That path stays readable until E25.
 */
export const LAUNCHES = ["orchestrator", "thread"] as const;
export type Launch = (typeof LAUNCHES)[number];

/** A worker of a thread: an hc terminal whose parent is the thread's (hc run --parent). */
export interface WorkerRef {
  terminal: string;
  name: string | null;
  /** hc's agent status (working, blocked, done, idle), null for a program that reports none. */
  status: string | null;
}

/** A card started as a thread: its slug, folder and terminal. */
export interface ThreadRef {
  slug: string;
  folder: string;
  /** Its worktree's branch; null without a project. */
  branch: string | null;
  terminal: string;
  space: string | null;
  /** Its Pi session id (`pi --session-id`), to resume it when the card starts again (O15). */
  session: string | null;
}

export interface OrchestratorRef {
  terminal: string;
  name: string;
  space: string | null;
}

/** A file attached to a card: the daemon's own copy, under its state dir. */
export interface Attachment {
  id: string;
  name: string;
  size: number;
  mime: string | null;
  /** Absolute. */
  path: string;
}

/**
 * A quick-thread (model.json, quick-thread): a card with no project and no worktree, started the
 * moment it is asked. Null on every other card, and on every card saved before E23: only a card
 * made by `Kanban.quick` has it, so nothing that clears them can reach an older card.
 */
export interface QuickThread {
  /** Kept by the person (quick.keep): it is never cleared. */
  kept: boolean;
  /** Since when its Pi has been idle after a turn; null while it works or waits for the person. */
  answeredAt: number | null;
  /** When the registry cleared it (quick.clear): archived, nothing deleted. */
  clearedAt: number | null;
}

export interface Card {
  id: string;
  title: string;
  prompt: string;
  /** A project key (see projects.ts), or null until one is picked. */
  project: string | null;
  priority: Priority;
  factors: Factors | null;
  column: Column;
  createdAt: number;
  updatedAt: number;
  movedAt: number;
  startedAt: number | null;
  launch: Launch;
  orchestrator: OrchestratorRef | null;
  thread: ThreadRef | null;
  quick: QuickThread | null;
  /** What its thread says it is doing, in one sentence (`herdr-kanban status`). */
  line: string | null;
  /** Exclusive resources its thread took (`herdr-kanban claim`), freed when it leaves In progress. */
  claims: string[];
  /** Its thread's workers, as hc showed them at the registry's last look (E13). */
  workers: WorkerRef[];
  /** Its thread is asking the person something (blocked in hc): thread.ask. */
  needsYou: boolean;
  review: string | null;
  /**
   * When its last review came, and when the run it reports had started: Send back keeps neither
   * (movedAt, startedAt), and finding an old orchestrator's work needs that window (A24).
   */
  reviewed: { at: number; startedAt: number | null } | null;
  /** A To-do card's requirements at the last pass; cleared when it changes column. */
  requirements: Requirement[];
  /** Why a To-do card hasn't started, from the last scheduler pass. */
  waiting: string[];
  error: string | null;
  attachments: Attachment[];
}

/**
 * A thread's suggestion of a new thread (model.json proposal, A12): no queue for the person. The
 * dispatcher's stateless judge decides at once, accepted (a To-do card with @<parent>) or
 * dismissed, with a reason; the person may reverse either (proposal.override).
 */
export const PROPOSAL_STATES = ["judging", "accepted", "dismissed"] as const;
export type ProposalState = (typeof PROPOSAL_STATES)[number];
export interface Proposal {
  id: string;
  /** The card whose thread proposed it. */
  parent: string;
  title: string;
  brief: string;
  /** A project key; the parent's unless the thread named another. */
  project: string | null;
  /** The conditions the thread proposed for it, set on its card when accepted. */
  factors: { ramGB?: number; exclusive?: string[]; after?: string[]; when?: string[] } | null;
  state: ProposalState;
  createdAt: number;
  decidedBy: "judge" | "arthur" | null;
  reason: string | null;
  /** When it was decided. */
  at: number | null;
  /** The person reversed the judge's decision. */
  overridden: boolean;
  /** The card made for it when accepted (null when dismissed, or when its card was removed). */
  card: string | null;
  /** Calls to the judge that gave no decision since it was proposed, and the last one's time. */
  tries: number;
  triedAt: number | null;
  error: string | null;
  /** The judge failed PROPOSAL_MAX_TRIES times: no more calls, the person decides (Need you). */
  needsYou: boolean;
}

/** No limit on how many cards run (A10): a card's requirements decide when it starts. */
export interface Settings {
  /** Cards start only while at least this much RAM stays free (GB). */
  minFreeRamGB: number;
  mcpEnabled: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  minFreeRamGB: 4,
  mcpEnabled: false,
};

export interface Project {
  /** The nix-sidebar's repo key: JSON [machine, git common dir]. */
  key: string;
  name: string;
  /** The repo's own folder, where its project orchestrator runs. */
  root: string;
}

export interface PairedClient {
  id: string;
  name: string;
  /** sha256 of the bearer token, hex. */
  hash: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export type OrchestratorStatus = "missing" | "idle" | "done" | "working" | "blocked" | "error" | "unknown";
