// The daemon's core: the store, the scheduler loop that moves To-do cards to In
// progress by starting each as a thread (or, for an old card, sending it to its orchestrator).
import { Store, StoreError, type CardInput, type ProposalInput } from "./store.ts";
import { Pairing } from "./pairing.ts";
import { CHECKS, orderTodo, plan, why, type Check } from "./scheduler.ts";
import { JUDGE_AGAIN_MS, PROPOSAL_MAX_TRIES, PROPOSAL_RETRY_MS, piJudge, piProposalJudge, type Judge, type ProposalJudge } from "./judge.ts";
import { dispatchText, findOrchestrator, herdr as realHerdr, type Found, type Herdr } from "./herdr.ts";
import { commonDir, discover, distinct, projectOf, projectSpaces } from "./projects.ts";
import { freeRamGB } from "./system.ts";
import { startThread, threadHost, type ThreadHost } from "./thread.ts";
import { findPriorWork, gatherPrior, inherited, noFacts, type PriorFacts, type PriorWork } from "./prior.ts";
import { Attachments } from "./attachments.ts";
import { answeredStatus, clearable, newQuick, quickTitle } from "./quick.ts";
import { join } from "node:path";
import type { Attachment, Card, Column, OrchestratorStatus, Project, Proposal, Requirement } from "./types.ts";

/** A card's fields, and its attachments: the full list of ids, kept or staged. */
export type KanbanCardInput = CardInput & { attachments?: string[] };

export interface KanbanOptions {
  dir: string;
  /** How the orchestrator reaches us: `herdr-kanban` on PATH, or a test's own command. */
  cli?: string;
  herdr?: Herdr;
  /** Where cards started as threads run (thread.ts). */
  threads?: ThreadHost;
  /** The command a thread's Pi starts with: `pi`, or a test's stand-in. */
  pi?: string[];
  /** Whose ~/.herdr a thread without a project lives in, and whose Pi sessions are read (A24). */
  home?: string;
  /** What git and Pi's sessions know of an old card's work (prior.ts gatherPrior, read-only). */
  priorFacts?: (card: Card, project: Project | null) => Promise<PriorFacts>;
  ram?: () => Promise<number | null>;
  checks?: Check[];
  /** Who judges conditions in words: `pi --print` in the dispatcher's role by default. */
  judge?: Judge;
  /** Who decides a thread's proposal (E17): the same `pi --print`, asked {accept, reason}. */
  proposalJudge?: ProposalJudge;
  /** The command the default judge runs instead of `pi` (a test's stand-in). */
  judgePi?: string[];
  /**
   * Whether Herdr's spaces and project spaces add projects (true by default). Off, the daemon
   * knows only the projects it is given (add-project) and those already in its state: a test's
   * daemon must never start a thread in one of the person's repos.
   */
  discover?: boolean;
  now?: () => number;
  tickMs?: number;
  log?: (msg: string) => void;
}

const RETRY_MS = 120_000;

// A start that failed is retried, but not at once.
const backoff: Check = {
  kind: "retry",
  check: (c, ctx) => (c.error ? [{ what: "a pause after an error", unmet: ctx.now - c.movedAt < RETRY_MS ? `retrying soon after: ${c.error}` : null }] : []),
};

export class Kanban {
  readonly store: Store;
  readonly pairing: Pairing;
  readonly attachments: Attachments;
  readonly cli: string;
  private herdr: Herdr;
  private threads: ThreadHost;
  private pi: string[];
  private home: string | undefined;
  private priorFacts: (card: Card, project: Project | null) => Promise<PriorFacts>;
  private ram: () => Promise<number | null>;
  private checks: Check[];
  private judge: Judge;
  private proposalJudge: ProposalJudge;
  private judging: Promise<void> | null = null;
  private now: () => number;
  private log: (msg: string) => void;
  private orchestrators = new Map<string, Found | null>();
  private freeRam: number | null = null;
  private ticking: Promise<void> | null = null;
  private reaping = new Set<Promise<void>>();
  private again = false;
  private timer: NodeJS.Timeout | null = null;
  private tickMs: number;
  private discovers: boolean;

  constructor(o: KanbanOptions) {
    this.store = new Store(o.dir);
    this.attachments = new Attachments(join(o.dir, "attachments"));
    this.pairing = new Pairing({ clients: this.store.clients(), onChange: () => this.store.clientsChanged() });
    this.cli = o.cli ?? "herdr-kanban";
    this.herdr = o.herdr ?? realHerdr;
    this.threads = o.threads ?? threadHost;
    this.pi = o.pi ?? ["pi"];
    this.home = o.home;
    this.priorFacts = o.priorFacts ?? ((card, project) => gatherPrior(card, project, { home: this.home, now: this.now() }));
    this.ram = o.ram ?? freeRamGB;
    this.checks = [...(o.checks ?? CHECKS), backoff];
    this.judge = o.judge ?? piJudge({ pi: o.judgePi ?? ["pi"], cwd: join(o.dir, "judge") });
    this.proposalJudge = o.proposalJudge ?? piProposalJudge({ pi: o.judgePi ?? ["pi"], cwd: join(o.dir, "judge") });
    this.now = o.now ?? Date.now;
    this.log = o.log ?? ((m) => console.log(`${new Date().toISOString()} ${m}`));
    this.tickMs = o.tickMs ?? 15_000;
    this.discovers = o.discover ?? true;
  }

  start() {
    this.attachments.sweep(new Set(this.store.cards().map((c) => c.id)));
    this.timer = setInterval(() => this.poke(), this.tickMs);
    this.poke();
  }

  stop() { if (this.timer) clearInterval(this.timer); }

  // ---- Edits (from the local API and MCP) ----

  create(input: KanbanCardInput): Card {
    const { attachments, ...fields } = input;
    if (fields.project) this.mustProject(fields.project);
    const files = this.resolve(attachments ?? [], []);
    const c = this.store.create(fields);
    if (files.length) this.store.patch(c.id, { attachments: this.apply(c.id, files, []) });
    this.poke();
    return c;
  }

  update(id: string, input: KanbanCardInput): Card {
    if (input.project) this.mustProject(input.project);
    const { column, attachments, ...fields } = input;
    const before = this.store.get(id)?.attachments ?? [];
    const files = attachments === undefined ? null : this.resolve(attachments, before);
    const c = this.store.update(id, fields);
    if (files) this.store.patch(id, { attachments: this.apply(id, files, before) });
    if (column) return this.move(id, column);
    this.poke();
    return c;
  }

  /** Dragging a card into In progress starts it now, whatever its requirements say. */
  move(id: string, column: Column): Card {
    const c = this.store.get(id);
    if (!c) throw new StoreError(`no card ${id}`, 404);
    if (column === "in_progress" && c.column !== "in_progress") {
      if (!c.project && c.launch !== "thread") throw new StoreError("pick a project first");
      this.mark(c);
      void this.refresh().then(() => this.deliver(c)).catch((e) => this.log(`${id}: ${e}`));
      return c;
    }
    const leaving = c.column === "in_progress" && column !== "in_progress";
    this.store.move(id, column);
    if (leaving) this.reap(c);
    this.poke();
    return c;
  }

  /**
   * The thread's own way to Review, refused while hc shows it live workers (O14): their exit
   * notes would wake it, at full context, right after its review, and hc has no silent kill.
   * When hc can't be read the review goes through: the reap stays the safety net.
   */
  async review(id: string, summary: string): Promise<Card> {
    const before = this.store.get(id);
    if (!before) throw new StoreError(`no card ${id}`, 404);
    if (before.quick) throw new StoreError(`${id} is a quick thread: it has no review`, 409);
    const t = before.column === "in_progress" ? Kanban.threadTerminal(before) : null;
    if (t) {
      const alive = ((await this.threads.terminals()) ?? []).filter((x) => x.parent === t && x.address !== t);
      if (alive.length) {
        const names = alive.map((w) => `${w.address}${w.name ? ` (${w.name})` : ""}`).join(", ");
        throw new StoreError(`${id} still has live workers: ${names}. Stop them first (hc kill <t> for each), then run review again.`, 409);
      }
    }
    const c = this.store.review(id, summary);
    this.log(`${id} → review: ${summary.slice(0, 120)}`);
    this.reap(c);
    this.poke();
    return c;
  }

  // A thread's signals (E12): what it is doing, and the exclusive resources it holds. None
  // wakes a model: they are recorded, and the UI and the scheduler read them.
  status(id: string, line: string): Card { return this.store.status(id, line); }

  claim(id: string, resource: string): Card {
    const c = this.store.claim(id, resource);
    this.log(`${id} claims ${resource}`);
    return c;
  }

  release(id: string, resource?: string): Card {
    const c = this.store.release(id, resource);
    this.poke();
    return c;
  }

  /**
   * A thread suggests a new thread (thread.propose-new). Recorded as judging and returned at once:
   * the thread goes on with its task, and the judge decides on a pass (A12).
   */
  propose(parent: string, input: ProposalInput): Proposal {
    if (input?.project) this.mustProject(input.project);
    const p = this.store.propose(parent, input ?? {});
    this.log(`${parent} proposes ${p.id}: ${p.title.slice(0, 120)}`);
    this.poke();
    return p;
  }

  /**
   * The person reverses a decision (proposal.override), either way, or decides one the judge
   * hasn't yet. Accepting makes the card; dismissing removes it while it hasn't started (in
   * Backlog or To-do, no thread), and otherwise leaves it to be stopped as any other.
   */
  override(pid: string, to: unknown, reason?: unknown): { proposal: Proposal; note: string | null } {
    const p = this.store.proposal(pid);
    if (!p) throw new StoreError(`no proposal ${pid}`, 404);
    if (to !== "accepted" && to !== "dismissed") throw new StoreError("to is accepted or dismissed");
    if (reason !== undefined && typeof reason !== "string") throw new StoreError("reason is a sentence");
    if (p.state === to) throw new StoreError(`${pid} is ${to} already`, 409);
    const reversed = p.overridden || p.decidedBy === "judge";
    let note: string | null = null;
    if (to === "dismissed" && p.card) {
      const c = this.store.get(p.card);
      if (!c) this.store.patchProposal(pid, { card: null });
      else if ((c.column === "todo" || c.column === "backlog") && !c.thread) {
        this.remove(c.id);
        this.store.patchProposal(pid, { card: null });
        note = `removed card ${c.id}, which hadn't started`;
      } else note = `card ${c.id} has started (${c.column.replace("_", " ")}): stop it as any other`;
    }
    const said = reason?.trim() || (p.reason ? `reversed by the person (the judge said: ${p.reason})` : "decided by the person");
    this.decide(pid, to, "arthur", said);
    this.store.patchProposal(pid, { overridden: reversed });
    this.log(`${pid} → ${to} by the person${note ? `; ${note}` : ""}`);
    this.poke();
    return { proposal: this.store.proposal(pid)!, note };
  }

  /** Records a decision; an accepted proposal gets its card once (thread.create-from-proposal). */
  private decide(pid: string, to: "accepted" | "dismissed", by: "judge" | "arthur", reason: string) {
    const p = this.store.proposal(pid)!;
    let card = p.card && this.store.get(p.card) ? p.card : null;
    if (to === "accepted" && !card) card = this.cardFor(p, by, reason);
    this.store.patchProposal(pid, { state: to, decidedBy: by, reason, at: this.now(), card, error: null, needsYou: false });
  }

  /**
   * An Up next thread card, its brief naming the thread that proposed it (@<slug>) and why it was
   * accepted; the conditions the thread proposed are its requirements. A reference, not an
   * `after`: it doesn't wait for its parent.
   */
  private cardFor(p: Proposal, by: "judge" | "arthur", reason: string): string {
    const parent = this.store.get(p.parent);
    const who = parent?.thread?.slug ? `@${parent.thread.slug} (card ${p.parent})` : `@${p.parent}`;
    const prompt = `${p.brief}

Proposed by ${who}${parent ? `, while on "${parent.title}"` : ""}. Accepted ${by === "judge" ? "by the dispatcher's judge" : "by the person"}: ${reason}`;
    const project = p.project && this.store.projects().some((x) => x.key === p.project) ? p.project : null;
    const c = this.store.create({ title: p.title, prompt, project, priority: parent?.priority ?? 1, column: "todo", launch: "thread" });
    if (p.factors) this.store.update(c.id, { factors: p.factors });
    this.log(`${p.id} → card ${c.id} (${c.title.slice(0, 80)})`);
    return c.id;
  }

  remove(id: string) {
    const c = this.store.get(id);
    if (c?.column === "in_progress") this.reap(c);
    this.store.remove(id);
    this.attachments.removeCard(id);
    this.poke();
  }

  // Checked whole before anything moves: each id is one the card has, or a staged file.
  private resolve(ids: unknown, current: Attachment[]): { att: Attachment; staged: boolean }[] {
    if (!Array.isArray(ids)) throw new StoreError("attachments must be a list of attachment ids");
    if (new Set(ids).size !== ids.length) throw new StoreError("an attachment is listed twice");
    return ids.map((id) => {
      const kept = current.find((a) => a.id === id);
      if (kept) return { att: kept, staged: false };
      const staged = this.attachments.staged(id);
      if (!staged) throw new StoreError(`no attachment ${id} (stage it with POST /api/attachments first)`, 404);
      return { att: staged, staged: true };
    });
  }

  // The card's new list: staged files moved in, dropped ones deleted.
  private apply(cardId: string, files: { att: Attachment; staged: boolean }[], before: Attachment[]): Attachment[] {
    // Deleted first: a file replaced by one of the same name keeps that name.
    for (const a of before) if (!files.some((f) => f.att.id === a.id)) this.attachments.removeFile(a);
    return files.map((f) => (f.staged ? this.attachments.adopt(cardId, f.att) : f.att));
  }

  projects(): Project[] { return this.store.projects(); }

  /** A repo no Herdr space is in yet, by any folder inside it. */
  async addProject(folder: string): Promise<Project> {
    if (typeof folder !== "string" || !folder.startsWith("/")) throw new StoreError("folder must be an absolute path");
    const common = await commonDir(folder);
    if (!common) throw new StoreError(`${folder} isn't in a git repo`);
    const key = projectOf(common).key;
    if (!this.store.projects().some((p) => p.key === key)) this.store.setProjects(distinct([...this.store.projects(), projectOf(common)]));
    return this.store.projects().find((p) => p.key === key)!;
  }

  private mustProject(key: string) {
    if (!this.store.projects().some((p) => p.key === key)) throw new StoreError(`unknown project ${key} (see list_projects)`);
  }

  // ---- The scheduler ----

  /** Schedule a pass soon; passes never overlap (a poke during one runs another after). */
  poke() {
    if (this.ticking) { this.again = true; return; }
    this.ticking = (async () => {
      do {
        this.again = false;
        try { await this.tick(); } catch (e) { this.log(`tick failed: ${(e as Error).stack}`); }
      } while (this.again);
      this.ticking = null;
    })();
  }

  /** Resolves once the current pass (and any it queued) is over. */
  async settled() {
    while (this.ticking || this.reaping.size || this.judging) await Promise.all([this.ticking, this.judging, ...this.reaping]);
  }

  async refresh() {
    const [spaces, ram, recorded] = await Promise.all([this.herdr.ls(), this.ram(), projectSpaces()]);
    this.freeRam = ram;
    if (spaces) {
      const folders = this.discovers ? spaces.filter((s) => !s.machine).map((s) => s.folder) : [];
      this.store.setProjects(await discover(folders, this.discovers ? recorded : {}, () => this.store.projects()));
      for (const p of this.store.projects()) this.orchestrators.set(p.key, findOrchestrator(spaces, p, recorded[p.key] ?? this.startedSpace(p.key)));
    }
  }

  // The space this daemon last started the project's orchestrator in, until the sidebar records it.
  private startedSpace(key: string): string | null {
    const cs = this.store.cards().filter((c) => c.project === key && c.orchestrator?.space).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
    return cs[0]?.orchestrator?.space ?? null;
  }

  orchestratorStatus(key: string): OrchestratorStatus {
    return this.orchestrators.get(key)?.status ?? "missing";
  }

  // ---- Threads' workers (E13) ----

  // ---- Quick-threads (E23) ----

  /**
   * quick.ask: a thread with no project and no worktree, started at once: no conditions, no Up
   * next. It is an ordinary card (launch thread, no project) with `quick` set, so the thread
   * machinery, the status line and hc's view of it are the ones every thread has.
   */
  quick(prompt: unknown, attachments: unknown = []): Card {
    if (typeof prompt !== "string" || !prompt.trim()) throw new StoreError("a quick thread needs a question");
    const files = this.resolve(attachments, []);
    const c = this.store.create({ title: quickTitle(prompt), prompt, project: null, column: "todo", launch: "thread" });
    this.store.patch(c.id, { quick: newQuick(), ...(files.length ? { attachments: this.apply(c.id, files, []) } : {}) });
    const card = this.store.get(c.id)!;
    this.mark(card);
    // Tracked with the reaps, so settled() waits for the start.
    const started = this.deliver(card).catch((e) => this.log(`${card.id}: ${(e as Error).message}`));
    this.reaping.add(started);
    void started.finally(() => this.reaping.delete(started));
    this.log(`${card.id} quick thread: ${card.title}`);
    return this.store.get(c.id)!;
  }

  /** quick.keep: an answered quick-thread the person wants to keep; it is never cleared. */
  keep(id: string): Card {
    const c = this.store.get(id);
    if (!c) throw new StoreError(`no card ${id}`, 404);
    if (!c.quick || c.quick.clearedAt !== null) throw new StoreError(`${id} isn't a quick thread`, 409);
    if (c.quick.kept) return c;
    if (c.quick.answeredAt === null) throw new StoreError(`${id} hasn't answered yet: keep it once it has`, 409);
    this.store.patch(id, { quick: { ...c.quick, kept: true } });
    this.log(`${id} kept`);
    return this.store.get(id)!;
  }

  /**
   * quick.clear: the quick-threads answered for three days and not kept are archived: the card
   * leaves In progress (Done) with `clearedAt`, and the sidebar stops listing it. Nothing is
   * deleted: not the card, not its folder, not its Pi session or terminal.
   */
  sweepQuick(): string[] {
    const now = this.now();
    const out: string[] = [];
    for (const c of this.store.cards()) {
      if (!clearable(c, now)) continue;
      this.store.patch(c.id, { column: "done", movedAt: now, quick: { ...c.quick!, clearedAt: now }, needsYou: false, claims: [] });
      this.log(`${c.id} quick thread cleared (answered ${Math.round((now - c.quick!.answeredAt!) / 3600_000)} h ago, not kept): archived, nothing deleted`);
      out.push(c.id);
    }
    return out;
  }

  /** A running thread card: only these have workers to see and to reap. */
  private static threadTerminal(c: Card): string | null {
    return c.launch === "thread" && typeof c.thread?.terminal === "string" && c.thread.terminal ? c.thread.terminal : null;
  }

  /** hc's children of each running thread are its workers; a blocked thread needs the person. */
  private async lookAtThreads() {
    const running = this.store.cards().filter((c) => c.column === "in_progress" && Kanban.threadTerminal(c));
    if (!running.length) return;
    const terminals = await this.threads.terminals();
    if (!terminals) return;
    for (const c of running) {
      const t = Kanban.threadTerminal(c)!;
      const self = terminals.find((x) => x.address === t);
      const workers = terminals.filter((x) => x.parent === t).map((x) => ({ terminal: x.address, name: x.name ?? null, status: x.status ?? null }));
      // The registry's own rule until conventions/status.js holds it (E27): blocked is a question.
      this.store.patch(c.id, { workers, needsYou: self?.status === "blocked" });
      // A quick-thread is answered while its Pi is idle (or gone); working or asking, it isn't.
      if (c.quick && c.quick.clearedAt === null) {
        const answered = !self || answeredStatus(self.status);
        const busy = self?.status === "working" || self?.status === "blocked";
        if (answered && c.quick.answeredAt === null) this.store.patch(c.id, { quick: { ...c.quick, answeredAt: this.now() } });
        else if (busy && c.quick.answeredAt !== null) this.store.patch(c.id, { quick: { ...c.quick, answeredAt: null } });
      }
    }
  }

  /**
   * A thread that leaves In progress (review, stop, done, deleted) has its live workers closed
   * (worker.reap), read from hc now, not from the last look. Never anything but the children of
   * a thread card's own terminal.
   */
  private reap(card: Card) {
    const t = Kanban.threadTerminal(card);
    if (!t) return;
    const done = (async () => {
      const terminals = await this.threads.terminals();
      for (const w of (terminals ?? []).filter((x) => x.parent === t && x.address !== t)) {
        try { await this.threads.kill(w.address); this.log(`${card.id}: closed worker ${w.address}${w.name ? ` (${w.name})` : ""}`); }
        catch (e) { this.log(`${card.id}: couldn't close worker ${w.address}: ${(e as Error).message}`); }
      }
      if (this.store.get(card.id)) this.store.patch(card.id, { workers: [], needsYou: false });
    })().catch((e) => this.log(`${card.id}: reap failed: ${(e as Error).message}`));
    this.reaping.add(done);
    void done.finally(() => this.reaping.delete(done));
  }

  async tick() {
    await this.refresh();
    await this.lookAtThreads();
    this.sweepQuick();
    const now = this.now();
    const { start, waiting, requirements } = plan({
      now, settings: this.store.settings(), cards: this.store.cards(), freeRamGB: this.freeRam,
      orchestratorStatus: (p) => this.orchestratorStatus(p),
    }, this.checks);
    for (const c of this.store.cards()) {
      if (c.column === "todo") this.store.patch(c.id, { waiting: waiting.get(c.id) ?? [], requirements: requirements.get(c.id) ?? [] });
    }
    this.askJudge(now);
    for (const c of start) this.mark(c);
    for (const c of start) await this.deliver(c);
  }

  // ---- The judge (E15) ----

  /**
   * One condition in words to the judge, if one is due: never judged since its card entered
   * To-do, or unmet for 30 minutes. One call at a time, and every outcome (an error included)
   * is stamped, so a failing judge is asked again in 30 minutes, not at every pass.
   */
  private askJudge(now: number) {
    if (this.judging || this.askProposal(now)) return;
    for (const c of orderTodo(this.store.cards())) {
      const r = c.requirements.find((r) => r.kind === "judged" && (r.state === "unchecked" || (r.state === "unmet" && r.at !== null && now - r.at >= JUDGE_AGAIN_MS)));
      if (!r) continue;
      this.setJudged(c.id, r.what, { state: "judging", at: now }, false);
      const asked = (async () => {
        let verdict: Pick<Requirement, "state" | "reason">;
        try {
          const v = await this.judge({ card: c, condition: r.what, facts: this.facts(c, now) });
          verdict = { state: v.met ? "met" : "unmet", reason: v.reason };
        } catch (e) {
          verdict = { state: "unmet", reason: `the judge couldn't answer (${(e as Error).message.slice(0, 200)})` };
        }
        this.log(`${c.id}: judged "${r.what.slice(0, 80)}": ${verdict.state}, ${verdict.reason}`);
        this.setJudged(c.id, r.what, { ...verdict, at: this.now() }, true);
        this.poke();
      })();
      this.judging = asked.finally(() => { this.judging = null; });
      return;
    }
  }

  /**
   * A proposal to the judge (A12), before any condition: model.json expects its decision within
   * a minute. A call that gives none leaves it judging, asked again at once, then every 5 minutes,
   * 5 calls at most: then it needs the person, who decides with an override. A decision that comes
   * after the person's is dropped.
   */
  private askProposal(now: number): boolean {
    const p = this.store.proposals().find((x) => x.state === "judging" && x.tries < PROPOSAL_MAX_TRIES && (x.tries <= 1 || x.triedAt === null || now - x.triedAt >= PROPOSAL_RETRY_MS));
    if (!p) return false;
    const parent = this.store.get(p.parent) ?? null;
    const open = this.store.cards().filter((c) => c.column !== "done" && c.id !== p.parent);
    const project = this.store.projects().find((x) => x.key === p.project)?.name ?? null;
    const asked = (async () => {
      try {
        const v = await this.proposalJudge({ proposal: p, parent, project, open });
        if (this.store.proposal(p.id)?.state !== "judging") { this.log(`${p.id}: the judge's late ${v.accept ? "accept" : "dismiss"} dropped (decided meanwhile)`); return; }
        this.decide(p.id, v.accept ? "accepted" : "dismissed", "judge", v.reason);
        this.log(`${p.id} judged: ${v.accept ? "accepted" : "dismissed"}, ${v.reason}`);
      } catch (e) {
        const cur = this.store.proposal(p.id);
        const msg = `the judge couldn't answer (${(e as Error).message.slice(0, 200)})`;
        const tries = (cur?.tries ?? 0) + 1;
        const giveUp = tries >= PROPOSAL_MAX_TRIES;
        if (cur?.state === "judging") this.store.patchProposal(p.id, { tries, triedAt: this.now(), error: msg, needsYou: giveUp });
        this.log(`${p.id}: ${msg}; ${giveUp ? `${tries} tries: no more, it needs the person` : "still judging"}`);
      }
      this.poke();
    })();
    this.judging = asked.finally(() => { this.judging = null; });
    return true;
  }

  // Unless the card left To-do, or (onlyJudging) its condition was asked again meanwhile.
  private setJudged(id: string, what: string, fields: Partial<Requirement>, onlyJudging: boolean) {
    const c = this.store.get(id);
    if (!c || c.column !== "todo") return;
    const reqs = c.requirements.map((r) => (r.kind === "judged" && r.what === what && (!onlyJudging || r.state === "judging") ? { ...r, ...fields } : r));
    this.store.patch(id, { requirements: reqs, waiting: reqs.filter((r) => r.state !== "met").map(why) });
  }

  /** What the registry knows that a condition may hinge on: the judge has nothing else. */
  private facts(card: Card, now: number): string[] {
    const d = new Date(now);
    const project = this.store.projects().find((p) => p.key === card.project)?.name;
    const running = this.store.cards().filter((c) => c.column === "in_progress");
    return [
      `now: ${d.toLocaleString("en-GB", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
      `the task's project: ${project ?? "none"}`,
      `in progress (${running.length}): ${running.slice(0, 15).map((c) => `${c.id} "${c.title.slice(0, 80)}"${c.line ? ` (${c.line.slice(0, 100)})` : ""}`).join("; ") || "nothing"}`,
      `free RAM: ${this.freeRam === null ? "unknown" : `${Math.round(this.freeRam * 10) / 10} GB`}`,
      ...card.requirements.filter((r) => r.kind !== "judged").map((r) => `its other requirement, ${r.kind} ${r.what}: ${r.state}`),
    ];
  }

  // In progress at once, so no other pass picks it while it's being delivered.
  // The judge's verdicts stay: a start that fails sends the card back to To-do, where they still
  // hold, rather than calling the judge again at every retry. Its review too, until a start
  // succeeds: an old orchestrator's card needs it to find its work again (A24).
  private mark(card: Card) {
    const now = this.now();
    this.store.patch(card.id, { column: "in_progress", startedAt: now, movedAt: now, waiting: [], requirements: card.requirements.filter((r) => r.kind === "judged"), error: null });
  }

  private async deliver(card: Card) {
    if (card.launch === "thread") return this.startThread(card);
    const project = this.store.projects().find((p) => p.key === card.project);
    const found = project ? this.orchestrators.get(project.key) ?? null : null;
    try {
      if (!project) throw new Error("its project isn't known any more");
      const text = dispatchText(card, this.cli);
      let ref;
      if (found?.terminal) {
        await this.herdr.send(found.terminal, found.status, text);
        ref = { terminal: found.terminal, name: project.name, space: found.space };
      } else {
        ref = await this.herdr.start(project, found?.space ?? null, text);
      }
      this.store.patch(card.id, { orchestrator: ref, review: null });
      // Until the next look, the orchestrator counts as working on it.
      this.orchestrators.set(project.key, { terminal: ref.terminal, space: ref.space ?? "", tab: null, status: "working" });
      this.log(`${card.id} → ${ref.terminal} (${project.name})`);
    } catch (e) {
      const msg = (e as Error).message;
      this.log(`${card.id} dispatch failed: ${msg}`);
      this.store.patch(card.id, { column: "todo", startedAt: null, movedAt: this.now(), error: msg.slice(0, 500) });
    }
  }

  // A thread of its own instead of the project's orchestrator (E11): a failed start goes back
  // to To-do with its error, like a failed dispatch.
  private async startThread(card: Card) {
    try {
      const project = card.project ? this.store.projects().find((p) => p.key === card.project) : null;
      if (card.project && !project) throw new Error("its project isn't known any more");
      const taken = new Set(this.store.cards().filter((c) => c.id !== card.id && c.thread).map((c) => c.thread!.slug));
      const prior = inherited(card) ? await this.priorWork(card, project ?? null) : null;
      const { ref, how } = await startThread(card, project ?? null, { host: this.threads, cli: this.cli, pi: this.pi, taken, home: this.home, log: this.log, prior });
      // An old card's orchestrator ref is stale once it runs as a thread: the UI shows the thread.
      this.store.patch(card.id, { thread: ref, orchestrator: null, review: null });
      this.log(`${card.id} → thread ${ref.slug} ${how} in ${ref.terminal} (${ref.folder})`);
    } catch (e) {
      const msg = (e as Error).message;
      this.log(`${card.id} thread start failed: ${msg}`);
      this.store.patch(card.id, { column: "todo", startedAt: null, movedAt: this.now(), error: msg.slice(0, 500) });
    }
  }

  /**
   * The work an old orchestrator did on the card (A24), for its thread's brief and worktree. A
   * lookup that fails says so in its evidence: the thread starts anyway, told to look first.
   */
  private async priorWork(card: Card, project: Project | null): Promise<PriorWork> {
    let w: PriorWork;
    try { w = findPriorWork(card, await this.priorFacts(card, project)); }
    catch (e) { w = findPriorWork(card, { ...noFacts(), errors: [`the project's git and sessions: ${(e as Error).message.slice(0, 200)}`] }); }
    const found = w.merged ? `in ${w.base ?? w.merged.into} (${w.merged.sha.slice(0, 8)})` : w.branch ? `on ${w.branch}` : "not found";
    this.log(`${card.id}: previous work ${found}, ${w.confidence}: ${[...w.evidence, ...w.leads].join("; ").slice(0, 600)}`);
    return w;
  }

  // ---- What the UI shows ----

  snapshot(extra: Record<string, unknown> = {}) {
    const orchestrators: Record<string, OrchestratorStatus> = {};
    for (const p of this.store.projects()) orchestrators[p.key] = this.orchestratorStatus(p.key);
    return {
      version: this.store.version,
      cards: this.store.cards(),
      proposals: this.store.proposals(),
      settings: this.store.settings(),
      projects: this.store.projects(),
      orchestrators,
      freeRamGB: this.freeRam,
      pairing: { pending: this.pairing.pending(), clients: this.pairing.list() },
      ...extra,
    };
  }
}
