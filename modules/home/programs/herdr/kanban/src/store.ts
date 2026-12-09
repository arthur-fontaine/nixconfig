// The cards, settings, known projects and paired clients, in one JSON file written
// atomically (temp file, then rename) a moment after each change.
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { COLUMNS, DEFAULT_SETTINGS, LAUNCHES, type Card, type Launch, type Column, type PairedClient, type Priority, type Project, type Proposal, type Settings } from "./types.ts";

export class StoreError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

interface State {
  next: number;
  cards: Card[];
  settings: Settings;
  projects: Project[];
  clients: PairedClient[];
  proposals: Proposal[];
  nextProposal: number;
}

/** What a thread proposes: `herdr-kanban propose <id> --title … --brief …`. */
export interface ProposalInput {
  title?: string;
  brief?: string;
  project?: string | null;
  factors?: CardInput["factors"];
}

export interface CardInput {
  title?: string;
  prompt?: string;
  project?: string | null;
  priority?: number;
  column?: Column;
  launch?: Launch;
  /** Set by hand on a card that exists. */
  factors?: { ramGB?: number; exclusive?: string[]; after?: string[]; when?: string[] };
}

const MAX_TEXT = 100_000;
const MAX_LINE = 300;
const MAX_BRIEF = 20_000;
export const MAX_RAM_GB = 512;
/** An exclusive resource's name: "ios-simulator", "my-gpu". */
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG = 40;
/** A judged condition: a sentence, and a handful per card (each is a model call). */
const MAX_WHEN = 300, MAX_WHENS = 5;
const CARD_ID = /^k\d+$/;
/**
 * A card saved before `launch` existed starts as a thread (E19), unless an orchestrator is on it
 * right now: that one keeps its orchestrator until its review. Saved explicit from then on.
 */
const legacyLaunch = (c: Pick<Card, "column" | "orchestrator" | "thread">): Launch =>
  c.column === "in_progress" && c.orchestrator && !c.thread ? "orchestrator" : "thread";

/** An old card leaves its orchestrator with In progress (review, stop, done): it starts again as a thread. */
const leaveOrchestrator = (c: Card) => { if (c.launch === "orchestrator") c.launch = "thread"; };

const NO_FACTORS = { ramGB: 0, exclusive: [] as string[], after: [] as string[], when: [] as string[], notes: "" };

export class Store {
  readonly dir: string;
  readonly now: () => number;
  version = 1;
  private state: State;
  private waiters = new Set<() => void>();
  private pending: Promise<void> | null = null;
  private dirty = false;

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir;
    this.now = now;
    mkdirSync(dir, { recursive: true });
    this.state = this.load();
  }

  private get file() { return join(this.dir, "state.json"); }

  private load(): State {
    const empty: State = { next: 1, cards: [], settings: { ...DEFAULT_SETTINGS }, projects: [], clients: [], proposals: [], nextProposal: 1 };
    if (!existsSync(this.file)) return empty;
    try {
      const s = JSON.parse(readFileSync(this.file, "utf8"));
      // Cards saved before attachments existed have none. Sonnet's estimates and the token
      // budget are gone: a state written with them reads without them.
      const cards = (s.cards ?? []).map(({ estimate: _e, estimating: _s, ...c }: Card & { estimate?: unknown; estimating?: unknown }) => ({
        ...c,
        launch: c.launch ?? legacyLaunch(c),
        thread: c.thread ? { ...c.thread, session: c.thread.session ?? null } : null,
        line: c.line ?? null,
        quick: c.quick ?? null,
        claims: c.claims ?? [],
        workers: c.workers ?? [],
        needsYou: c.needsYou ?? false,
        // A card in Review saved before `reviewed` existed: its last move was its review.
        reviewed: c.reviewed ?? (c.column === "review" ? { at: c.movedAt, startedAt: c.startedAt ?? null } : null),
        attachments: c.attachments ?? [],
        factors: c.factors ? { ramGB: c.factors.ramGB ?? 0, exclusive: c.factors.exclusive ?? [], after: c.factors.after ?? [], when: c.factors.when ?? [], notes: c.factors.notes ?? "" } : null,
        // A judgement cut by a restart is asked again.
        requirements: (c.requirements ?? []).map((r) => (r.state === "judging" ? { ...r, state: "unchecked" as const, at: null } : r)),
      }));
      const settings = Object.fromEntries(Object.entries({ ...DEFAULT_SETTINGS, ...s.settings }).filter(([k]) => k in DEFAULT_SETTINGS)) as unknown as Settings;
      const proposals = (s.proposals ?? []).map((p: Proposal) => ({ ...p, needsYou: p.needsYou ?? false }));
      return { ...empty, ...s, cards, settings, proposals };
    } catch {
      renameSync(this.file, `${this.file}.corrupt-${this.now()}`);
      return empty;
    }
  }

  // Changes are coalesced: one write per burst, always of the latest state.
  private changed_() {
    this.version++;
    this.dirty = true;
    for (const w of this.waiters) w();
    this.waiters.clear();
    if (!this.pending) this.pending = Promise.resolve().then(() => this.write());
  }

  private async write() {
    while (this.dirty) {
      this.dirty = false;
      const tmp = `${this.file}.tmp-${process.pid}`;
      await writeFile(tmp, JSON.stringify(this.state, null, 2));
      await rename(tmp, this.file);
    }
    this.pending = null;
  }

  async flush() { while (this.pending) await this.pending; }

  /** Synchronous save, for exit paths. */
  saveNow() {
    const tmp = `${this.file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.file);
  }

  /** Resolves true when the version moves past `since`, false after `ms`. */
  changed(since: number, ms: number): Promise<boolean> {
    if (this.version > since) return Promise.resolve(true);
    return new Promise((resolve) => {
      const wake = () => { clearTimeout(t); resolve(true); };
      const t = setTimeout(() => { this.waiters.delete(wake); resolve(false); }, ms);
      this.waiters.add(wake);
    });
  }

  cards(): Card[] { return this.state.cards; }
  get(id: string): Card | undefined { return this.state.cards.find((c) => c.id === id); }
  private must(id: string): Card {
    const c = this.get(id);
    if (!c) throw new StoreError(`no card ${id}`, 404);
    return c;
  }

  create(input: CardInput): Card {
    const now = this.now();
    const fields = this.validate({ prompt: "", project: null, priority: 1, column: "backlog", ...input }, true);
    const card: Card = {
      id: `k${this.state.next++}`, title: "", prompt: "", project: null, priority: 1, column: "backlog", launch: "thread",
      ...fields,
      factors: null,
      createdAt: now, updatedAt: now, movedAt: now, startedAt: null,
      orchestrator: null, thread: null, quick: null, line: null, claims: [], workers: [], needsYou: false, review: null, reviewed: null, requirements: [], waiting: [], error: null, attachments: [],
    };
    this.state.cards.push(card);
    this.changed_();
    return card;
  }

  update(id: string, input: CardInput): Card {
    const c = this.must(id);
    const { column, factors, ...fields } = this.validate(input, false);
    Object.assign(c, fields, { updatedAt: this.now() });
    if (factors) c.factors = { ...NO_FACTORS, ...c.factors, ...factors };
    if (column && column !== c.column) this.move(id, column);
    else this.changed_();
    return c;
  }

  /** Any column but Review: only the orchestrator's `herdr-kanban review` gets a card there. */
  move(id: string, column: Column): Card {
    const c = this.must(id);
    if (!COLUMNS.includes(column)) throw new StoreError(`no column ${column}`);
    if (column === "review") throw new StoreError("only `herdr-kanban review <id> <summary>` moves a card to Review");
    if (c.column === column) return c;
    c.column = column;
    c.movedAt = c.updatedAt = this.now();
    if (column !== "todo") c.waiting = [];
    // Entering To-do again asks every condition again, the judge's included.
    c.requirements = [];
    if (column === "todo" || column === "backlog") c.error = null;
    // Out of In progress, its thread's claims go back (claim.release).
    if (column !== "in_progress") { c.claims = []; leaveOrchestrator(c); }
    this.changed_();
    return c;
  }

  review(id: string, summary: string): Card {
    const c = this.must(id);
    if (typeof summary !== "string" || !summary.trim()) throw new StoreError("a review needs a summary");
    c.column = "review";
    c.review = summary.trim().slice(0, MAX_TEXT);
    c.movedAt = c.updatedAt = this.now();
    c.reviewed = { at: c.movedAt, startedAt: c.startedAt };
    c.waiting = [];
    c.requirements = [];
    c.claims = [];
    leaveOrchestrator(c);
    this.changed_();
    return c;
  }

  /** The thread's one sentence about what it is doing now; its row shows it. */
  status(id: string, line: string): Card {
    const c = this.must(id);
    if (typeof line !== "string" || !line.trim()) throw new StoreError("a status is one sentence");
    c.line = line.trim().replace(/\s+/g, " ").slice(0, MAX_LINE);
    this.changed_();
    return c;
  }

  /** Who holds an exclusive resource: a card in progress that declared it or claimed it. */
  holder(resource: string, except?: string): Card | undefined {
    return this.state.cards.find((c) => c.id !== except && c.column === "in_progress" && (c.claims.includes(resource) || c.factors?.exclusive.includes(resource)));
  }

  /** A running card takes an exclusive resource, refused while another holds it (claim.take). */
  claim(id: string, resource: string): Card {
    const c = this.must(id);
    if (typeof resource !== "string" || resource.length > MAX_SLUG || !SLUG.test(resource)) throw new StoreError(`${JSON.stringify(resource)} isn't a resource name (lowercase letters, digits and dashes, ${MAX_SLUG} at most)`);
    if (c.column !== "in_progress") throw new StoreError(`${id} isn't in progress: only a running thread claims`, 409);
    const other = this.holder(resource, id);
    if (other) throw new StoreError(`${resource} is held by ${other.id} (${other.title.slice(0, 80)})`, 409);
    if (!c.claims.includes(resource)) { c.claims = [...c.claims, resource]; this.changed_(); }
    return c;
  }

  /** Gives back one resource, or all of them. */
  release(id: string, resource?: string): Card {
    const c = this.must(id);
    const kept = resource ? c.claims.filter((r) => r !== resource) : [];
    if (kept.length !== c.claims.length) { c.claims = kept; this.changed_(); }
    return c;
  }

  remove(id: string) {
    this.must(id);
    this.state.cards = this.state.cards.filter((c) => c.id !== id);
    this.changed_();
  }

  /** Daemon-side fields: dispatch, waiting reasons. */
  patch(id: string, fields: Partial<Card>) {
    const c = this.must(id);
    const before = JSON.stringify(c);
    Object.assign(c, fields);
    if (JSON.stringify(c) !== before) this.changed_();
    return c;
  }

  proposals(): Proposal[] { return this.state.proposals; }
  proposal(id: string): Proposal | undefined { return this.state.proposals.find((p) => p.id === id); }

  /**
   * A thread's proposal, judging until the judge decides. The same title from the same card while
   * it is still judged is the same proposal: a thread that runs propose twice makes one.
   */
  propose(parent: string, input: ProposalInput): Proposal {
    const card = this.must(parent);
    for (const k of Object.keys(input ?? {})) if (!["title", "brief", "project", "factors"].includes(k)) throw new StoreError(`unknown field ${k}`);
    const title = typeof input.title === "string" ? input.title.trim().replace(/\s+/g, " ").slice(0, 500) : "";
    const brief = typeof input.brief === "string" ? input.brief.trim().slice(0, MAX_BRIEF) : "";
    if (!title) throw new StoreError("a proposal needs a title");
    if (!brief) throw new StoreError("a proposal needs a brief: what the new thread is to do, and why it isn't yours");
    if (input.project !== undefined && input.project !== null && typeof input.project !== "string") throw new StoreError("project must be a project key or null");
    const factors = input.factors === undefined ? null : this.validateFactors(input.factors);
    const same = this.state.proposals.find((p) => p.parent === parent && p.state === "judging" && p.title.toLowerCase() === title.toLowerCase());
    if (same) return same;
    const p: Proposal = {
      id: `p${this.state.nextProposal++}`, parent, title, brief, project: input.project === undefined ? card.project : input.project || null, factors,
      state: "judging", createdAt: this.now(), decidedBy: null, reason: null, at: null, overridden: false, card: null, tries: 0, triedAt: null, error: null, needsYou: false,
    };
    this.state.proposals.push(p);
    this.changed_();
    return p;
  }

  /** Daemon-side fields of a proposal: the judge's decision, the person's override. */
  patchProposal(id: string, fields: Partial<Proposal>): Proposal {
    const p = this.proposal(id);
    if (!p) throw new StoreError(`no proposal ${id}`, 404);
    Object.assign(p, fields);
    this.changed_();
    return p;
  }

  settings(): Settings { return this.state.settings; }
  setSettings(patch: Partial<Settings>): Settings {
    const next = { ...this.state.settings };
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in DEFAULT_SETTINGS)) throw new StoreError(`no setting ${k}`);
      const want = typeof (DEFAULT_SETTINGS as any)[k];
      if (typeof v !== want || (want === "number" && (!Number.isFinite(v) || (v as number) < 0))) throw new StoreError(`bad value for ${k}`);
      (next as any)[k] = v;
    }
    this.state.settings = next;
    this.changed_();
    return next;
  }

  projects(): Project[] { return this.state.projects; }
  setProjects(projects: Project[]) {
    if (JSON.stringify(projects) === JSON.stringify(this.state.projects)) return;
    this.state.projects = projects;
    this.changed_();
  }

  /** The live array Pairing edits; call clientsChanged() after. */
  clients(): PairedClient[] { return this.state.clients; }
  clientsChanged() { this.changed_(); }

  private validate(input: CardInput, creating: boolean) {
    const out: CardInput & { priority?: Priority } = {};
    const known = ["title", "prompt", "project", "priority", "column", "launch", ...(creating ? [] : ["factors"])];
    for (const k of Object.keys(input)) if (!known.includes(k)) throw new StoreError(`unknown field ${k}`);
    if (input.title !== undefined || creating) {
      if (typeof input.title !== "string" || !input.title.trim()) throw new StoreError("a card needs a title");
      out.title = input.title.trim().slice(0, 500);
    }
    if (input.prompt !== undefined) {
      if (typeof input.prompt !== "string") throw new StoreError("prompt must be text");
      out.prompt = input.prompt.slice(0, MAX_TEXT);
    }
    if (input.project !== undefined) {
      if (input.project !== null && typeof input.project !== "string") throw new StoreError("project must be a project key or null");
      out.project = input.project || null;
    }
    if (input.priority !== undefined) {
      if (![0, 1, 2, 3].includes(input.priority)) throw new StoreError("priority is 0 (low) to 3 (urgent)");
      out.priority = input.priority as Priority;
    }
    if (input.column !== undefined) {
      if (!COLUMNS.includes(input.column)) throw new StoreError(`no column ${input.column}`);
      if (input.column === "review") throw new StoreError("only `herdr-kanban review` moves a card to Review");
      out.column = input.column;
    }
    if (input.launch !== undefined) {
      if (!LAUNCHES.includes(input.launch)) throw new StoreError(`launch is ${LAUNCHES.join(" or ")}`);
      // E19: no card goes to an orchestrator any more; the ones that already do keep it.
      if (input.launch === "orchestrator") throw new StoreError("launch orchestrator is gone: a card starts as a thread");
      out.launch = input.launch;
    }
    if (input.factors !== undefined) out.factors = this.validateFactors(input.factors);
    return out;
  }

  private validateFactors(f: unknown): NonNullable<CardInput["factors"]> {
    if (!f || typeof f !== "object" || Array.isArray(f)) throw new StoreError("factors is an object: { ramGB?, exclusive?, after?, when? }");
    const out: NonNullable<CardInput["factors"]> = {};
    for (const k of Object.keys(f)) if (!["ramGB", "exclusive", "after", "when"].includes(k)) throw new StoreError(`factors.${k} can't be set (only ramGB, exclusive, after and when)`);
    const { ramGB, exclusive, after, when } = f as Record<string, unknown>;
    if (after !== undefined) {
      if (!Array.isArray(after) || after.some((x) => typeof x !== "string")) throw new StoreError("factors.after is a list of card ids");
      const ids = after.map((x: string) => x.trim().replace(/^@/, ""));
      const bad = ids.find((x) => !CARD_ID.test(x));
      if (bad !== undefined) throw new StoreError(`factors.after: ${JSON.stringify(bad)} isn't a card id (k12)`);
      out.after = [...new Set(ids)];
    }
    if (when !== undefined) {
      if (!Array.isArray(when) || when.some((x) => typeof x !== "string")) throw new StoreError("factors.when is a list of conditions in words");
      const texts = [...new Set(when.map((x: string) => x.trim().replace(/\s+/g, " ")).filter(Boolean))];
      if (texts.length > MAX_WHENS || texts.some((x) => x.length > MAX_WHEN)) throw new StoreError(`factors.when: at most ${MAX_WHENS} conditions of ${MAX_WHEN} characters`);
      out.when = texts;
    }
    if (ramGB !== undefined) {
      if (typeof ramGB !== "number" || !Number.isFinite(ramGB) || ramGB < 0 || ramGB > MAX_RAM_GB) throw new StoreError(`factors.ramGB is 0 to ${MAX_RAM_GB} GB`);
      out.ramGB = ramGB;
    }
    if (exclusive !== undefined) {
      if (!Array.isArray(exclusive)) throw new StoreError("factors.exclusive is a list of resource names");
      for (const x of exclusive) {
        if (typeof x !== "string" || x.length > MAX_SLUG || !SLUG.test(x)) throw new StoreError(`factors.exclusive: ${JSON.stringify(x)} isn't a resource name (lowercase letters, digits and dashes, ${MAX_SLUG} at most)`);
      }
      out.exclusive = [...new Set(exclusive as string[])];
    }
    return out;
  }
}
