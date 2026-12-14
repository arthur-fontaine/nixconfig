// The left sidebar (A15): the Dispatcher row (the dispatcher's Pi, O11; its own island above the
// sidebar when the layout has a "dispatcher" block, drawn by this mod with { part: "dispatcher" }), a bar of statuses, and under
// it a flat list of what the picked status holds: agent sessions, their hc workers as child
// rows, kanban cards (O9), and under Idle the spaces and worktrees no session runs in (A20). A row reads as its name, its folder's label (_lib/folder.js,
// unique among the rows shown) and its state. Terminal tabs aren't listed (O12).
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, h_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { spaces, panes, agents, terminals, machines, run, openOverlay, exec, theme, layout, setAgentOrder, pickFolder, home, focused, nextCommand, props, notify, shared, setShared } from "herdr";
import { tabLabel } from "../_lib/tabs.js";
import { folderLabels, folderOf } from "../_lib/folder.js";
import { attentionRegistry } from "../_lib/attention.js";
import { convBusy } from "../../conventions/status.js";
import { apiBase, COLUMNS, ago, waitLabel, livePending, spacedCode } from "../_lib/cards.js";
import { THREAD_STATUSES, threadBarWidths, threadBuckets, threadDispatcherCommands, threadIsAgent, threadIsDispatcher, threadTopSessions, threadWorkers, threadIsCommand, threadWorkerStatus, threadMatches, threadSubLabel, threadFocus, threadIdle, threadIdleCommands, threadParseWorktrees, threadParseBranchDates, threadProposalDecision, threadProposalGestures, threadProposalCommand, threadCardGestures, threadCardCommand, threadCardOpens, threadIsQuick, threadQuickState, threadQuickGestures, threadQuickCommand } from "./model.js";

const ICON = (n) => `mods/my-workspace-chrome/icons/${n}.svg`;
// Pi's mark as Herdr's program table has it, for rows with no program at hand (workers).
const PI = { icon: "icons/pi.svg", tint: true };
// A folder's repo and branch are read again this rarely (a cd lands on a new key, read at once;
// a turn ending reads its folder again, since an agent is what switches branches).
const STALE = 60000;
// The title line of a two-line row: 12.5 px text's line box.
const TITLE = 18;
// A space's place: where its first terminal is, else the folder it was made on.
function placeOf(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((x) => x.id));
  return ps.find((p) => tabs.has(p.tab) && p.terminal && p.cwd)?.cwd || s.folder || null;
}
const EMPTY = { no_project: "No quick thread.", in_progress: "Nothing running.", need_you: "Nothing needs you.", review: "Nothing to review.", up_next: "Nothing next.", backlog: "Nothing waits.", done: "Nothing done yet.", idle: "Nothing idle." };

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
// The layout gives the Dispatcher row an island of its own (k49): the list leaves it out.
const ownIsland = () => Boolean(find(layout(), "dispatcher"));
const base = (p) => String(p).replace(/\/+$/, "").split("/").pop();

export default class Sidebar extends View {
  init(_props, cx) {
    // The Dispatcher island's instance: only its row, so no second poll, command loop or timers
    // competing with the list's.
    if (props()?.part === "dispatcher") { this.part = "dispatcher"; this.hovered = null; return; }
    this.port = props()?.port ?? null; // a test daemon's, else the launchd one
    this.git = {}; // JSON [machine, cwd] -> { common, branch } (branch "" when detached), or null outside git
    this.working = {}; // session address -> working at the last look
    this.trees = {}; // JSON [machine, common dir] -> its worktrees [{ on, path, branch, folder }]
    this.treesAt = {};
    this.listing = new Set(); // repos whose worktrees are being read
    this.checked = {};
    this.checking = new Set();
    this.cards = null; // the kanban daemon's, null while it doesn't answer
    this.proposals = []; // its proposals, kept for the rows that will show them
    this.hovered = null;
    this.filter = "";
    this.picked = localStorage.getItem("status") ?? "in_progress";
    if (!THREAD_STATUSES.some((s) => s.id === this.picked)) this.picked = "in_progress";
    this.bar = VirtualListScrollHandle.new(); // the status bar's scroll, moved to show the pick
    this.barShown = null; // the bar's segments on screen at the last frame
    this.input = InputState.new({ placeholder: "Filter" });
    this.input.on("change", (_e, cx) => { this.filter = this.input.value().trim().toLowerCase(); cx.notify(); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.openFirst(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        // ⌘⇧F (my-threads.filter in keys.json) puts the keyboard in the filter.
        if (command === "filter") this.input.focus();
        // filter:<text>: the filter set by script (checks that need a row on screen); "filter:" clears it.
        else if (command.startsWith("filter:")) { this.input.set_value(command.slice(7)); this.filter = command.slice(7).trim().toLowerCase(); }
        // status:<id>: the bar's pick, by script (in_progress, need_you, review, up_next, backlog, done).
        else if (command.startsWith("status:")) this.pick(command.slice(7));
        // open:<path>: an Idle row's click, by its folder (scripts, checks).
        // proposal:<pid>:<accept|dismiss>: the override a hover button makes, by script.
        else if (threadProposalCommand(command)) this.override(threadProposalCommand(command));
        // card:<id>:<column>: a card's move, by script (what a row's buttons do); new: the capture dialog.
        else if (threadCardCommand(command)) this.move(threadCardCommand(command));
        else if (command === "new") this.capture();
        // quick: the quick-thread composer (⌃⇧N); quick:keep:<id>: Keep, by script.
        else if (command === "quick") this.openQuick();
        else if (threadQuickCommand(command)) this.keep(threadQuickCommand(command).id);
        // new-in:<path>: the + of an Idle row, by its folder (scripts, checks).
        else if (command.startsWith("new-in:")) {
          const row = this.model().buckets.idle.find((r) => r.path === command.slice(7).replace(/\/+$/, ""));
          if (row) this.newIn(row);
        }
        // settings: the kanban's settings dialog (MCP, pairing code, paired agents, limits).
        else if (command === "settings") this.openSettings();
        // card-click:<id>: what a click on its row does (Herdr has no pointer for checks).
        else if (command.startsWith("card-click:")) {
          const card = (this.cards ?? []).find((c) => c.id === command.slice(11));
          if (card) this.clickCard(card);
        }
        // card-open:<id>: a card's dialog, as a right-click on its row opens it.
        else if (command.startsWith("card-open:")) {
          const card = (this.cards ?? []).find((c) => c.id === command.slice(10));
          if (card) this.openCard(card);
        }
        // hover:<row id>: a row drawn as under the pointer (its buttons), for checks and shots: Herdr
        // has no pointer to drive. "hover:" clears it.
        else if (command.startsWith("hover:")) this.hovered = command.slice(6) || null;
        else if (command.startsWith("open:")) {
          const row = this.model().buckets.idle.find((r) => r.path === command.slice(5).replace(/\/+$/, ""));
          if (row) this.openRow(row);
        }
        cx.notify();
      }
    });
    cx.spawn(async (cx) => this.poll(cx));
    // The pick kept from last time, scrolled to once the bar has been laid out.
    cx.timer.after(300, () => this.reveal());
    cx.timer.every(1000, (cx) => this.tick(cx));
    cx.timer.every(30000, (cx) => cx.notify());
  }

  pick(id) {
    if (!THREAD_STATUSES.some((s) => s.id === id)) return;
    this.picked = id;
    localStorage.setItem("status", id);
    this.reveal();
  }

  // The picked status into view when it is cut by the bar's edge (or not drawn yet): to the
  // middle, so its neighbours show which way the rest lies. One fully shown stays put.
  reveal() {
    const i = THREAD_STATUSES.findIndex((s) => s.id === this.picked), r = this.barShown;
    if (r && i > r.start && i < r.end - 1) return;
    this.bar.scroll_to_item(i, "center");
  }

  // The kanban daemon's long poll, as my-card reads it: an answer as soon as anything changes.
  async poll(cx) {
    let version = 0;
    for (;;) {
      try {
        const r = await fetch(`${apiBase(this.port)}/state?since=${version}`);
        const s = await r.json();
        if (!r.ok) throw new Error(s?.error ?? `HTTP ${r.status}`);
        this.cards = s.cards;
        this.proposals = s.proposals ?? [];
        this.publish();
        this.react(s, cx);
        version = s.version;
      } catch {
        this.cards = null;
        this.publish();
        version = 0;
        cx.notify();
        await new Promise((r) => cx.timer.after(3000, r));
        continue;
      }
      cx.notify();
    }
  }

  // The registry's part of ⌘J (my-status reads it; this mod is its one writer), only when it changed.
  publish() {
    const digest = attentionRegistry(this.cards, this.proposals);
    if (JSON.stringify(digest) !== JSON.stringify(shared("my-threads.attention") ?? shared("nix-sidebar.attention"))) setShared("my-threads.attention", digest);
  }

  // What the registry's snapshot asks of this sidebar: the pairing code in a toast, once.
  react(s, cx) {
    const pending = livePending(s.pairing?.pending ?? []);
    if (pending[0] && (shared("my-threads.toasted") ?? shared("nix-sidebar.toasted")) !== pending[0].code) {
      setShared("my-threads.toasted", pending[0].code);
      // The settings dialog, where the code shows large.
      notify({ title: "Pairing request", level: "info", timeout: 120_000, body: `${pending[0].client} wants to use the kanban. Code: ${spacedCode(pending[0].code)}`, action: { name: "my-threads.settings" } });
    }
    // The toast's code expires: nothing to redraw here, the dialog does.
  }

  // The repo of each session's folder: new folders at once, those where a turn just ended, the
  // others now and then.
  // Spaces' places too, for Idle; and each repo's worktrees, as often.
  tick(cx) {
    // A resized sidebar can push the picked status out of the bar: scrolled back into view.
    const width = find(layout(), "sidebar")?.size?.px ?? 0;
    if (width !== this.barWidth) { this.barWidth = width; this.barShown = null; this.reveal(); }
    const now = Date.now(), working = {};
    const due = (k, ended = false) => !this.checking.has(k) && (!(k in this.git) || ended || now - (this.checked[k] ?? 0) > STALE);
    for (const s of this.sessions()) {
      const k = JSON.stringify([s.on, s.cwd]);
      working[s.address] = convBusy(s.status);
      if (due(k, this.working[s.address] && !working[s.address])) this.check(k, cx);
    }
    this.working = working;
    const ps = panes();
    for (const s of spaces()) {
      const place = placeOf(s, ps);
      const k = JSON.stringify([s.machine ?? null, place]);
      if (place && due(k)) this.check(k, cx);
    }
    for (const repo of this.repos()) if (!this.listing.has(repo) && now - (this.treesAt[repo] ?? 0) > STALE) this.loadTrees(repo, cx);
  }

  // The repos open: those of the folders read (sessions' and spaces'), as [machine, common] keys.
  repos() {
    const out = new Set();
    for (const [k, g] of Object.entries(this.git)) if (g?.common) out.add(JSON.stringify([JSON.parse(k)[0], g.common]));
    return [...out];
  }

  loadTrees(repo, cx) {
    this.listing.add(repo);
    this.treesAt[repo] = Date.now();
    const [on, common] = JSON.parse(repo);
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", ["--git-dir", common, "worktree", "list", "--porcelain"], { cwd: common, on });
        const folder = folderOf({ cwd: common, common });
        const list = r.code === 0 ? threadParseWorktrees(r.stdout) : [];
        // Idle's sort key: one call for every branch's last commit; a detached worktree reads its HEAD.
        const refs = list.length ? await exec("git", ["--git-dir", common, "for-each-ref", "--format=%(refname:short) %(committerdate:unix)", "refs/heads"], { cwd: common, on }).catch(() => null) : null;
        const dates = refs?.code === 0 ? threadParseBranchDates(refs.stdout) : {};
        this.trees[repo] = await Promise.all(list.map(async (w) => {
          let at = w.branch ? dates[w.branch] ?? null : null;
          if (!w.branch) {
            const h = await exec("git", ["log", "-1", "--format=%ct"], { cwd: w.path, on }).catch(() => null);
            at = h?.code === 0 && /^\d+$/.test(h.stdout.trim()) ? Number(h.stdout.trim()) : null;
          }
          return { ...w, on, folder, at };
        }));
        cx.notify();
      } catch { this.trees[repo] ??= []; }
      finally { this.listing.delete(repo); }
    });
  }

  // Idle's rows (A20): spaces with no session, worktrees of the open repos with nothing in them.
  idle(sessions) {
    const ps = panes();
    const list = spaces().map((s) => {
      const place = placeOf(s, ps), on = s.machine ?? null;
      const git = this.git[JSON.stringify([on, place])] ?? null;
      return { id: s.id, name: s.name, on, place, active: s.active, folder: place ? folderOf({ cwd: place, common: git?.common }) : null, branch: git?.branch };
    });
    const worktrees = this.repos().flatMap((r) => this.trees[r] ?? []);
    return threadIdle({ spaces: list, worktrees, sessions, home: home() });
  }

  check(key, cx) {
    this.checking.add(key);
    this.checked[key] = Date.now();
    const [on, cwd] = JSON.parse(key);
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on });
        const common = r.code === 0 ? r.stdout.trim() : null;
        // Apart from rev-parse: --show-current also answers in a repo with no commit yet.
        const b = common ? await exec("git", ["branch", "--show-current"], { cwd, on }).catch(() => null) : null;
        const next = common ? { common, branch: b?.code === 0 ? b.stdout.trim() : "" } : null;
        const was = this.git[key];
        if (was?.common !== next?.common || was?.branch !== next?.branch || was === undefined) { this.git[key] = next; cx.notify(); }
      } catch { this.git[key] ??= null; }
      finally { this.checking.delete(key); }
    });
  }

  clearFilter(cx) {
    this.input.set_value("");
    this.filter = "";
    cx.notify();
  }

  // The keyboard back to the pane it came from.
  leaveFilter() {
    const pane = focused()?.pane;
    if (pane) run("pane.focus", { pane });
  }

  // Enter: the first row the filter kept (recorded by the last render), then back to it.
  openFirst(cx) {
    const row = this.first;
    if (!row) return;
    this.openRow(row);
    cx.timer.after(50, () => this.leaveFilter());
  }

  filterKey(e, cx) {
    if (e.key !== "escape") return;
    cx.stop_propagation();
    if (this.input.value()) this.clearFilter(cx);
    else this.leaveFilter();
  }

  // Reverses (or decides) a proposal, from judging too (I2); the poll shows the result.
  async override({ id, to }) {
    try {
      const r = await fetch(`${apiBase(this.port)}/proposals/${id}/override`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to }) });
      if (!r.ok) console.log(`override ${id}: ${(await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`}`);
    } catch (e) { console.log(`override ${id}: ${e?.message ?? e}`); }
  }

  // A card's move (a row's gesture): the daemon's errors (409, pick a project first) as the dialog notifies them.
  async move({ id, column }) {
    try {
      const r = await fetch(`${apiBase(this.port)}/cards/${id}/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ column }) });
      if (!r.ok) notify({ title: "Kanban", body: (await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`, level: "error" });
    } catch (e) { notify({ title: "Kanban", body: e?.message ?? String(e), level: "error" }); }
  }

  openSettings() {
    openOverlay({ mod: "my-card", kind: "dialog", width: 540, height: 660, props: { settings: true, port: this.port } });
  }

  // The capture: a new card, in Up next, in the card dialog.
  capture() {
    openOverlay({ mod: "my-card", kind: "dialog", width: 600, height: 760, props: { edit: null, column: "todo", port: this.port } });
  }

  // The composer of a quick thread (E23): a question, no project, started at once.
  openQuick() {
    openOverlay({ mod: "my-card", kind: "dialog", width: 560, height: 300, props: { quick: true, port: this.port } });
  }

  // Keep: an answered quick-thread is never cleared. The daemon refuses it before the answer.
  async keep(id) {
    try {
      const r = await fetch(`${apiBase(this.port)}/cards/${id}/keep`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      if (!r.ok) notify({ title: "Kanban", body: (await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`, level: "error" });
    } catch (e) { notify({ title: "Kanban", body: e?.message ?? String(e), level: "error" }); }
  }

  // The project an Idle row belongs to, as the daemon keys it: [machine, git common dir].
  projectOf(row) {
    const common = this.git[JSON.stringify([row.on ?? null, row.path])]?.common;
    return common ? JSON.stringify([row.on ?? null, common]) : null;
  }

  // + on a project's row: the card dialog with that project picked, so the thread is its.
  newIn(row) {
    const project = this.projectOf(row);
    openOverlay({ mod: "my-card", kind: "dialog", width: 600, height: 760, props: { edit: null, column: "todo", project, port: this.port } });
  }

  // A card's gestures as row buttons, the two a row has room for. A session's close x takes
  // the room left (none when the column has two).
  gestureButtons(row, t) {
    const c = row.card;
    if (c && threadIsQuick(c)) return threadQuickGestures(c).map((g) => this.small(`${g.id}-${c.id}`, g.icon, g.tip, () => this.keep(c.id), t));
    const out = c ? threadCardGestures(c.column).map((g) => this.small(`${g.id}-${c.id}`, g.icon, g.tip, () => this.move({ id: c.id, column: g.to }), t)) : [];
    if (row.kind === "session" && out.length < 2) out.push(this.small(`close-${row.address}`, "x", "Close", () => run(`my-status.close-pane:${row.pane}`), t));
    return out;
  }

  runAll(commands) { for (const [name, args] of commands) run(name, args); }

  // Every live agent session in the window's order (space, tab, pane), the home one left out.
  sessions() {
    const sp = spaces(), ps = panes(), h = home();
    const spaceOfTab = new Map();
    for (const s of sp) for (const t of s.tabs ?? []) spaceOfTab.set(t.id, s);
    const seq = new Map(agents().map((a) => [a.address, a.seq]));
    return ps.filter((p) => threadIsAgent(p) && spaceOfTab.has(p.tab) && !threadIsDispatcher(p.cwd, h)).map((p) => {
      const s = spaceOfTab.get(p.tab), tab = s.tabs.find((t) => t.id === p.tab);
      const on = s.machine ?? null, cwd = p.cwd || s.folder;
      const git = this.git[JSON.stringify([on, cwd])] ?? null;
      // As the tab bar names it (_lib/tabs.js): the session's name for Pi.
      const title = tabLabel({ named: tab.named, name: tab.name, lead: p, folder: s.folder });
      return { address: p.terminal, pane: p.pane, tab: p.tab, space: s.id, on, cwd, status: p.status, seq: seq.get(p.terminal) ?? 0, title, lead: p, folder: cwd ? folderOf({ cwd, common: git?.common }) : null, branch: git?.branch || null };
    });
  }

  // The dispatcher's Pi, if it runs: its status shows on the Dispatcher row.
  homePane() {
    const h = home();
    return panes().find((p) => threadIsAgent(p) && threadIsDispatcher(p.cwd, h)) ?? null;
  }

  // The Dispatcher row: its Pi, started in ~/.herdr/dispatcher (made first) when there is none.
  openHome(cx) {
    const commands = threadDispatcherCommands({ spaces: spaces(), panes: panes(), home: home() });
    const made = commands.find(([name]) => name === "space.new" || name === "tab.new");
    if (!made) return this.runAll(commands);
    cx.spawn(async () => {
      await exec("mkdir", ["-p", made[1].folder]).catch(() => null);
      this.runAll(commands);
    });
  }

  openRow(row) {
    if (row.kind === "card") return this.clickCard(row.card);
    if (row.kind === "idle") return this.runAll(threadIdleCommands(row));
    this.runAll([["space.select", { id: row.space }], ["tab.select", { id: row.tab }], ["pane.focus", { pane: row.pane }]]);
  }

  // A card's click: its thread's session when it has one in progress, else its dialog.
  clickCard(card) {
    if (!threadCardOpens(card)) return this.openCard(card);
    (async () => {
      try {
        const r = await fetch(`${apiBase(this.port)}/cards/${card.id}/open`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        if (!r.ok) notify({ title: "Kanban", body: (await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`, level: "error" });
      } catch (e) { notify({ title: "Kanban", body: e?.message ?? String(e), level: "error" }); }
    })();
  }

  // A card opens in my-card's dialog: the panel of its detail (edit, conditions, attachments).
  openCard(card) {
    openOverlay({ mod: "my-card", kind: "dialog", width: 600, height: 760, props: { edit: card.id, column: card.column, port: this.port } });
  }

  matches(text) { return !this.filter || String(text ?? "").toLowerCase().includes(this.filter); }

  // Status at the end of a row: one vocabulary everywhere (working ring, needs-you and done dots).
  status(t, status) {
    if (status === "working") return svg(ICON("loader")).size(12).flex_none().text_color(t.working).spin(900);
    if (status === "blocked" || status === "done") return div().flex_none().size(6).mx(3).rounded(3).bg(t[status]);
    return null;
  }

  // A program's mark: agents their glyph as Herdr draws it, terminals the prompt icon.
  picture(lead, t, size, strong = false) {
    const p = lead?.program;
    if (lead?.app === "pi" || p?.key === "pi") return this.mark(p?.icon ? p : PI, t, size, strong);
    if (!p?.icon || p.shell) return svg(ICON("terminal")).size(13).flex_none().text_color(t.dim);
    return this.mark(p, t, size, strong);
  }

  // The glyph: tinted in the row's color for a one-color mark, else the picture.
  mark(p, t, size, strong) {
    return p.tint ? svg(p.icon).size(size).flex_none().text_color(strong ? t.foreground : t.muted) : image(p.icon).w(size).h(size).flex_none();
  }

  // A row whose actions show on hover.
  hoverable(id, el) {
    return el.id(id).on_hover((on, cx) => {
      const next = on ? id : this.hovered === id ? null : this.hovered;
      if (next === this.hovered) return;
      this.hovered = next;
      cx.notify();
    });
  }

  // A row's action. The row under it is already on the hover or selected color, so the
  // button answers a step above both: the input border's color, half then mostly opaque.
  small(id, icon, tip, onClick, t) {
    return div().id(id).size(20).flex_none().rounded(6).flex().items_center().justify_center().text_color(t.dim)
      .hover((s) => s.bg(t.input + "80").text_color(t.foreground)).active((s) => s.bg(t.input + "b3")).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(ICON(icon)).size(12));
  }

  // The Dispatcher row, first (O11): it turns what you ask into threads, drawn as a project row was.
  // In its island (k49) the row is the island's inside: rounded as the island less its inset (14 − 6),
  // its mark and name 22 px in, as the list's rows have them.
  homeRow(t, island = false) {
    const p = this.homePane(), on = Boolean(p && focused()?.terminal === p.terminal);
    return this.hoverable("dispatcher", h_flex().h(28).px(island ? 16 : 10).gap(8).items_center().rounded(island ? 8 : 6).cursor_pointer()
      .when(on, (e) => e.bg(t.selected)).when(!on, (e) => e.hover((x) => x.bg(t.hover)).active((x) => x.bg(t.selected)))
      .tooltip("The dispatcher: a Pi in ~/.herdr/dispatcher that turns what you ask into threads")
      .on_click((_e, cx) => this.openHome(cx))
      .child(svg(ICON("send")).size(14).flex_none().text_color(t.foreground))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child("Dispatcher"))
      .when(Boolean(this.status(t, p?.status)), (e) => e.child(this.status(t, p.status))));
  }

  // The statuses, in the old switcher's vocabulary (a raised track, the picked one lifted), no
  // colours, on one line (A19) that scrolls sideways when the sidebar is too narrow for it. A
  // virtual list because it is the one row Herdr can scroll to an item: its segments are as wide
  // as their words (threadBarWidths), the spare width shared when they all fit.
  statusBar(buckets, t) {
    const counts = THREAD_STATUSES.map((s) => String(buckets[s.id].length));
    // The track's inside: the sidebar less the list's edges (px 6) and the track's padding (p 2).
    const inside = (find(layout(), "sidebar")?.size?.px ?? 0) - 16;
    const widths = threadBarWidths(THREAD_STATUSES.map((s, i) => [s.name, counts[i]]), inside);
    const last = THREAD_STATUSES.length - 1;
    // Built in the list's layout: no handlers here, the list's on_item_click picks.
    const seg = (i) => {
      const { id, name } = THREAD_STATUSES[i], on = this.picked === id;
      return h_flex().w(widths[i]).h(24).flex_none().when(i < last, (e) => e.pr(2))
        .child(h_flex().flex_1().min_w(0).h_full().gap(5).px(4).items_center().justify_center().rounded(5).text_size(12).cursor_pointer()
          .when(on, (e) => e.bg(t.background).border_1().border_color(t.border).text_color(t.foreground).font_medium())
          .when(!on, (e) => e.text_color(t.muted).hover((x) => x.text_color(t.foreground)))
          .child(div().min_w(0).truncate().child(name))
          .child(div().flex_none().font_normal().text_color(on ? t.muted : t.dim).child(counts[i])));
    };
    return div().id("statuses").flex_none().h(28).p(2).rounded(7).bg(t.raised)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_virtual_list("status-bar", THREAD_STATUSES.length, widths, (i) => THREAD_STATUSES[i].id, (range) => {
        this.barShown = { start: range.start, end: range.end };
        const out = [];
        for (let i = range.start; i < range.end; i++) out.push(seg(i));
        return out;
      }).track_scroll(this.bar).on_item_click((id, cx) => { this.pick(id); cx.notify(); }).size_full());
  }

  // A row's background by its focus (A22): the focused row's selected color, its family's the
  // same token at half strength, the others only on hover.
  focusBg(el, state, t) {
    if (state === "on") return el.bg(t.selected);
    if (state === "near") return el.bg(t.selected + "80").hover((x) => x.bg(t.selected)).active((x) => x.bg(t.selected));
    return el.hover((x) => x.bg(t.hover)).active((x) => x.bg(t.selected));
  }

  // On a two-line row, what sits beside the title (mark, state, action) is centred on the
  // title's line, not on both lines (A22): a box the title line's height.
  onTitle(el) { return div().h(TITLE).flex_none().flex().items_center().child(el); }

  // A session: its name over its folder's label and its branch, its state at the end.
  sessionRow(row, label, state, t) {
    const sub = row.card && threadIsQuick(row.card) ? threadQuickState(row.card) : threadSubLabel(label, row.branch);
    const id = `session-${row.address}`, mark = this.status(t, row.status);
    return this.hoverable(id, this.focusBg(h_flex().py(5).px(10).gap(8).items_start().rounded(6).cursor_pointer(), state, t)
      .on_click(() => this.openRow(row))
      // A thread's row goes to its session; its card (review, conditions, attachments) is a
      // right-click away, since the row's buttons are its gestures.
      .when(Boolean(row.card), (e) => e.tooltip("Right-click: the card")
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openCard(row.card); }))
      .child(this.onTitle(this.picture(row.lead, t, 14, true)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().h(TITLE).flex().items_center().min_w(0).child(div().truncate().text_size(12.5).font_medium().text_color(t.foreground).child(row.title)))
        .when(Boolean(sub), (e) => e.child(div().truncate().text_size(11).text_color(t.dim).child(sub)))
        .when(Boolean(row.line), (e) => e.child(div().truncate().text_size(11).text_color(t.dim).child(row.line))))
      .when(this.hovered === id, (e) => e.child(this.onTitle(h_flex().gap(2).children(this.gestureButtons(row, t)))))
      .when(Boolean(mark), (e) => e.child(this.onTitle(mark))));
  }

  // A session and its workers, as one group (A22): the workers indented under its title, on a
  // guide line from its mark down, so they read as its own.
  sessionGroup(row, label, t) {
    const focus = threadFocus(row.address, row.workers.map((x) => x.address), focused()?.terminal ?? null);
    const head = this.sessionRow(row, label, focus.get(row.address), t);
    return this.family(head, [...row.workers.map((x) => this.workerRow(x, focus.get(x.address), t)), ...this.proposalRows(row, t)], t);
  }

  // A thread's row and its children (workers, proposals) on one guide line.
  family(head, kids, t) {
    if (!kids.length) return head;
    return v_flex().gap(2).child(head)
      .child(v_flex().relative().gap(2)
        .child(div().absolute().top(0).bottom(6).left(16).w(1).bg(t.border))
        .children(kids));
  }

  proposalRows(row, t) { return (row.proposals ?? []).map((p) => this.proposalRow(p, t, true)); }

  // A proposal (A12): its state's mark, its title, the decision in dim words, the judge's reason in
  // the tooltip; on hover the override its state allows (Accept, Dismiss; both from judging, I2).
  proposalRow(p, t, child) {
    const id = `proposal-${p.id}`, icon = p.state === "accepted" ? "circle-check" : p.state === "dismissed" ? "x" : "circle-dashed";
    const gestures = { accept: ["check", "Accept"], dismiss: ["x", "Dismiss"] };
    return this.hoverable(id, h_flex().h(28).when(child, (e) => e.pl(32)).when(!child, (e) => e.pl(10)).pr(10).gap(8).items_center().rounded(6)
      .text_size(12.5).text_color(t.muted).hover((e) => e.bg(t.hover))
      .tooltip(p.reason || (p.state === "judging" ? "The judge hasn't decided yet" : p.state))
      .child(svg(ICON(icon)).size(12).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().child(p.title))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(threadProposalDecision(p)))
      .when(this.hovered === id, (e) => e.children(threadProposalGestures(p.state).map((g) =>
        this.small(`${g}-${p.id}`, gestures[g][0], gestures[g][1], () => this.override({ id: p.id, to: g === "accept" ? "accepted" : "dismissed" }), t)))));
  }

  // A card: its title over its project's label (and why it waits, for Up next), its column's mark.
  cardRow(row, label, t) {
    const c = row.card, id = `card-${c.id}`;
    const icon = COLUMNS.find((x) => x.id === c.column)?.icon ?? "circle";
    const sub = threadIsQuick(c) ? threadQuickState(c) : [label, c.column === "todo" ? waitLabel(c) : null].filter(Boolean).join(" · ");
    const head = this.hoverable(id, h_flex().py(5).px(10).gap(8).items_start().rounded(6).cursor_pointer()
      .hover((x) => x.bg(t.hover)).active((x) => x.bg(t.selected))
      .on_click(() => this.clickCard(c))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openCard(c); })
      .child(this.onTitle(svg(ICON(icon)).size(14).flex_none().text_color(t.muted)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().h(TITLE).flex().items_center().min_w(0).child(div().truncate().text_size(12.5).font_medium().text_color(t.foreground).child(c.title)))
        .when(Boolean(sub), (e) => e.child(div().truncate().text_size(11).text_color(t.dim).child(sub)))
        .when(Boolean(row.line), (e) => e.child(div().truncate().text_size(11).text_color(t.dim).child(row.line))))
      .when(this.hovered === id, (e) => e.child(this.onTitle(h_flex().gap(2).children(this.gestureButtons(row, t)))))
      .when(this.hovered !== id && Boolean(c.movedAt), (e) => e.child(this.onTitle(div().flex_none().text_size(11).text_color(t.dim).child(ago(c.movedAt))))));
    return this.family(head, this.proposalRows(row, t), t);
  }

  // An Idle row: a space (its folder's mark) or a worktree with nothing open (a branch's), named
  // by its folder over its repo's label and branch, as a session is.
  idleRow(row, label, t) {
    const sub = threadSubLabel(label, row.branch);
    const tip = row.space ? "Go to this space" : "Open a space with Pi in this worktree";
    return this.hoverable(`idle-${row.key}`, this.focusBg(h_flex().py(5).px(10).gap(8).items_start().rounded(6).cursor_pointer(), row.active ? "on" : null, t)
      .tooltip(tip)
      .on_click(() => this.openRow(row))
      .child(this.onTitle(svg(ICON(row.space ? "folder" : "git-branch")).size(14).flex_none().text_color(t.muted)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().h(TITLE).flex().items_center().min_w(0).child(div().truncate().text_size(12.5).font_medium().text_color(row.space ? t.foreground : t.muted).child(row.title)))
        .when(Boolean(sub), (e) => e.child(div().truncate().text_size(11).text_color(t.dim).child(sub))))
      // + on a repo's row: a new thread of that project (its card dialog, the project picked).
      .when(this.hovered === `idle-${row.key}` && Boolean(this.projectOf(row)), (e) => e.child(this.onTitle(this.small(`new-${row.key}`, "plus", "New thread in this project", () => this.newIn(row), t)))));
  }

  // A worker hc started: a click peeks at it. Its mark under its session's title (pl 32), as the
  // old tree put a tab under its worktree's name; the tree's 28 px row. A background command
  // (bash's `background: true`) is one too, with Stop on hover.
  workerRow(x, state, t) {
    const status = threadWorkerStatus(x), id = `worker-${x.address}`;
    const stop = threadIsCommand(x) && this.hovered === id;
    return this.hoverable(id, this.focusBg(h_flex().h(28).pl(32).pr(10).gap(8).items_center().rounded(6).cursor_pointer()
      .text_size(12.5).text_color(state ? t.foreground : t.muted).hover((e) => e.text_color(t.foreground)), state, t)
      .tooltip(`Peek at ${x.name ?? x.address}`)
      .on_click(() => run("terminal.peek", { terminal: x.address }))
      // hc leaves `agent` empty for a worker it started: Pi is known by its command too.
      .child(this.picture({ app: x.agent === "pi" || base(String(x.argv?.[0] ?? "")) === "pi" ? "pi" : null, program: null }, t, 12))
      .child(div().flex_1().min_w(0).truncate().child(x.name ?? x.address))
      .when(stop, (e) => e.child(this.small(`stop-${x.address}`, "square", "Stop", () => run("terminal.kill", { terminal: x.address }), t)))
      .when(!stop && Boolean(this.status(t, status)), (e) => e.child(this.status(t, status))));
  }

  // What the list shows: the picked status's rows, filtered, each with its folder's label.
  model() {
    const terms = terminals();
    const top = threadTopSessions(this.sessions(), terms).map((s) => ({ ...s, workers: threadWorkers(terms, s.address) }));
    const buckets = threadBuckets(top, this.cards, this.idle(this.sessions()), this.proposals);
    const rows = buckets[this.picked];
    const labels = folderLabels(rows.map((r) => r.folder).filter(Boolean));
    const label = (r) => (r.folder ? labels.get(r.folder) : null);
    const shown = rows.filter((r) => threadMatches(r, label(r), this.filter)).map((r) => ({ row: r, label: label(r) }));
    return { buckets, shown, sessions: top };
  }

  rail(t) {
    // The narrow rail: one mark per session, its status beside it.
    const { sessions } = this.model();
    const labels = folderLabels(sessions.map((s) => s.folder).filter(Boolean));
    return v_flex().size_full().bg(t.chrome).pt(6).gap(4).items_center()
      .children(sessions.map((s) => {
        const on = focused()?.terminal === s.address;
        const letter = [...(s.folder ? labels.get(s.folder).split("/").pop() : s.title)][0]?.toUpperCase() ?? "?";
        return h_flex().id(`rail-${s.address}`).size(30).rounded(6).items_center().justify_center().relative().tooltip(s.title)
          .when(on, (e) => e.bg(t.selected)).when(!on, (e) => e.hover((x) => x.bg(t.hover)).active((x) => x.bg(t.selected)))
          .on_click(() => this.openRow({ kind: "session", ...s }))
          .child(div().size(18).rounded(3).bg(on ? t.background : t.raised).flex().items_center().justify_center()
            .text_size(10).font_medium().text_color(on ? t.foreground : t.muted).child(letter))
          .when(s.status === "blocked" || s.status === "done", (e) => e.child(div().absolute().top(4).right(4).size(6).rounded(3).bg(t[s.status])));
      }));
  }

  // The Dispatcher island: the row, or on the rail its mark alone, its status as the rail's dot.
  dispatcherIsland(t) {
    if (!narrow()) return div().size_full().bg(t.chrome).child(this.homeRow(t, true));
    const p = this.homePane(), on = Boolean(p && focused()?.terminal === p.terminal);
    return h_flex().size_full().bg(t.chrome).items_center().justify_center()
      .child(h_flex().id("dispatcher").size(28).rounded(8).items_center().justify_center().relative().cursor_pointer()
        .tooltip("Dispatcher")
        .when(on, (e) => e.bg(t.selected)).when(!on, (e) => e.hover((x) => x.bg(t.hover)).active((x) => x.bg(t.selected)))
        .on_click((_e, cx) => this.openHome(cx))
        .child(svg(ICON("send")).size(14).flex_none().text_color(t.foreground))
        .when(p?.status === "blocked" || p?.status === "done", (e) => e.child(div().absolute().top(4).right(4).size(6).rounded(3).bg(t[p.status]))));
  }

  render() {
    const t = theme();
    if (this.part === "dispatcher") return this.dispatcherIsland(t);
    if (narrow()) return this.rail(t);
    const { buckets, shown, sessions } = this.model();
    // ⌘1…9 and agent.next go down the sessions as In progress lists them.
    setAgentOrder(sessions.map((s) => s.address));
    this.first = shown[0]?.row ?? null;
    const body = shown.map(({ row, label }) => row.kind === "card" ? this.cardRow(row, label, t)
      : row.kind === "idle" ? this.idleRow(row, label, t) : row.kind === "proposal" ? this.proposalRow(row.proposal, t, false) : this.sessionGroup(row, label, t));
    const cardsOnly = !["in_progress", "need_you", "idle"].includes(this.picked);
    const remote = machines().filter((m) => m.name && m.layout === "loading");
    const filled = Boolean(this.input.value());
    const note = (text) => div().px(10).py(8).text_size(12).text_color(t.dim).child(text);
    return v_flex().size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      // The filter, in the app's one field vocabulary (background + hairline, ring on focus),
      // its box on the rows' edges (px 6); text at the size of the rows it filters.
      // At the top of its own island (k49) the filter sits as far from the top as from the sides,
      // out of the island's corner.
      .child(h_flex().flex_none().px(6).pb(8).when(ownIsland(), (e) => e.pt(6)).gap(8).items_center()
        // In its island (k49), an islands field: no hairline, the status track's fill and radius
        // under it, the ring only on focus.
        .child(h_flex().id("filter").tooltip("Filter ⌘⇧F").flex_1().h(28).pl(10).pr(8).gap(7).items_center()
          .when(ownIsland(), (e) => e.rounded(8).bg(this.typing ? t.background : t.raised).border_1()
            .border_color(this.typing ? (t.ring ?? t.accent) : t.raised)
            .when(!this.typing, (x) => x.hover((y) => y.bg(t.hover).border_color(t.hover))))
          .when(!ownIsland(), (e) => e.rounded(6).bg(t.background).border_1().border_color(this.typing ? (t.ring ?? t.accent) : t.border)
            .when(!this.typing, (x) => x.hover((y) => y.border_color(t.input))))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_key_down((e, cx) => this.filterKey(e, cx))
          .child(svg(ICON("search")).size(13).flex_none().text_color(this.typing || filled ? t.muted : t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground))
          .when(filled, (e) => e.child(div().id("filter-clear").size(16).flex_none().rounded(4).flex().items_center().justify_center()
            .text_color(t.dim).hover((x) => x.bg(t.hover).text_color(t.foreground)).active((x) => x.bg(t.selected)).tooltip("Clear")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { this.clearFilter(cx); this.input.focus(); })
            .child(svg(ICON("x")).size(10)))))
        .child(div().id("new-card").size(28).flex_none().rounded(6).flex().items_center().justify_center().text_color(t.dim)
          .hover((x) => x.bg(t.hover).text_color(t.foreground)).active((x) => x.bg(t.selected)).tooltip("New card in Up next")
          .on_click(() => this.capture())
          .child(svg(ICON("plus")).size(14)))
        .child(div().id("open-folder").size(28).flex_none().rounded(6).flex().items_center().justify_center().text_color(t.dim)
          .hover((x) => x.bg(t.hover).text_color(t.foreground)).active((x) => x.bg(t.selected)).tooltip("Open a folder or repo")
          .on_click((_e, cx) => cx.spawn(async () => {
            const folder = await pickFolder({ prompt: "Open" });
            if (folder) run("space.new", { folder });
          }))
          .child(svg(ICON("folder-plus")).size(14))))
      .child(v_flex().flex_none().px(6).pb(8).gap(6)
        .when(!ownIsland(), (e) => e.child(this.homeRow(t)))
        .child(this.statusBar(buckets, t)))
      // Air between groups (A22): the old tree's 6 px between projects.
      .child(v_flex().id("sidebar-list").flex_1().min_h(0).px(6).gap(6).overflow_y_scrollbar()
        .children(body)
        .when(cardsOnly && this.cards === null, (e) => e.child(note("The kanban daemon isn't answering.")))
        .when(!body.length && !(cardsOnly && this.cards === null), (e) => e.child(note(this.filter ? "Nothing matches." : EMPTY[this.picked])))
        .when(remote.length > 0, (e) => e.child(div().px(10).py(6).text_size(11).text_color(t.dim).child(`Loading ${remote.map((m) => m.name).join(", ")}…`))));
  }
}
