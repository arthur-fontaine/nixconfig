// The status bar, and the one always-shown mod, so it also runs the keys bound
// to `nix-status.<command>` (a key reaches shown copies only):
//   jump      the next that needs you: agents blocked, then done; cards and proposals that wait; then
//             cards in Review (from nix-sidebar's registry digest); repeated, it moves on
//   back      where jump came from
//   dispatch  new worktree: a branch, then Pi or a terminal in it
//   worktree  the worktree dialog (new), worktrees (open)
//   review    the diff of the focused checkout, in the middle
//   editor    the focused checkout in Zed, else $VISUAL's GUI editor, else a Neovim tab
//   terminal  a terminal split under the selected session, in its folder: opens it, goes to it,
//             or closes it when it is focused (_lib/terminal.js; the Terminal button)
//   close-pane[:<pane>], close-tab[:<tab>], close-space[:<space>], close-spaces:<id>,<id>: every
//             close in the nix-* mods and ⌘W/⌘⇧W, asking only when something would be lost
//             (_lib/close.js); close-confirmed runs the one asked about
// Left: Terminal, the machine when not this computer, branch, then the agents that matter (need
// you, done, working). Right: key hints.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, panes, focused, theme, run, window, keys, nextCommand, openOverlay, exec, shared, setShared, layout, terminals, props } from "herdr";
import { convSessionDirName, convSessionHidden } from "../../conventions/pi-sessions.js";
import { convBusy, convUrgent } from "../../conventions/status.js";
import { closeAsk, closePlan, closeQuestion, closeTarget } from "../_lib/close.js";
import { terminalSplitStep, terminalSplitTip, terminalSplitsLive } from "../_lib/terminal.js";
import { attentionTargets, attentionAfter } from "../_lib/attention.js";

const ICON = (n) => `mods/nix-head/icons/${n}.svg`;

// The focused checkout: the focused pane's folder, else a terminal of the tab, else the space's.
function place() {
  const space = spaces().find((s) => s.active), f = focused(), ps = panes();
  const own = (p) => p.terminal && p.cwd;
  const pane = (f?.pane ? ps.find((p) => p.pane === f.pane && own(p)) : null) ?? ps.find((p) => p.tab === f?.tab && own(p));
  return { space, cwd: pane?.cwd || f?.cwd || space?.folder, on: space?.machine ?? null };
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// These keys were nix.<name> before they took their only writer's name: an old value still
// persisted in shared.json is read until the next write.
const sharedOld = (name) => shared("nix-status." + name) ?? shared("nix." + name);

export default class Status extends View {
  init(_props, cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        try { await this.command(command, cx); } catch {}
        cx.notify();
      }
    });
  }

  // What a close would do, nothing run: the plan and whether it asks. An idle Pi counts as
  // resumable only when the + popover would offer it (its git top's session folder, not hidden).
  async closeDecision(target) {
    const tops = {};
    // Only the panes this close would end (a pane, a tab, or whole spaces).
    const tabs = new Set(target.spaces ? spaces().filter((s) => target.spaces.includes(s.id)).flatMap((s) => (s.tabs ?? []).map((x) => x.id))
      : [target.tab ?? panes().find((p) => p.pane === target.pane)?.tab]);
    for (const p of panes().filter((x) => tabs.has(x.tab))) {
      const label = terminals().find((x) => x.address === p.terminal)?.labels?.["pi.session"];
      if (p.app !== "pi" || !label || !p.cwd) continue;
      const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: p.cwd }).catch(() => null);
      if (r?.code === 0) tops[p.terminal] = r.stdout.trim();
    }
    const plan = closePlan({ spaces: spaces(), panes: panes(), terminals: terminals(), hidden: convSessionHidden, dirName: convSessionDirName, tops }, target);
    return plan && { plan, ...closeAsk(plan) };
  }

  // A close: the commands at once when nothing would be lost, else one question first (Herdr's
  // own asks are skipped with confirmed: true, so they never stack on it). Not named close():
  // that is a View's teardown hook.
  async closeTarget(target) {
    const d = await this.closeDecision(target);
    if (!d) return;
    const { plan, ask, lost } = d;
    // A question left unanswered (cancelled) never runs later: a new close replaces it.
    setShared("nix-status.closePending", null);
    if (!ask) { for (const [name, args] of plan.commands) run(name, args); return; }
    setShared("nix-status.closePending", plan.commands);
    openOverlay({ mod: "confirm", kind: "dialog", width: 380, height: 170, props: { ...closeQuestion(plan.scope, lost), command: { name: "nix-status.close-confirmed" } } });
  }

  async command(c, cx) {
    const { space, cwd, on } = place();
    const f = focused();
    const target = closeTarget(c, { pane: f?.pane, tab: f?.tab, space: space?.id });
    // The target is taken from focus now, before anything is awaited.
    if (target) return this.closeTarget(target);
    if (c === "close-confirmed") {
      const pending = shared("nix-status.closePending") ?? [];
      setShared("nix-status.closePending", null);
      for (const [name, args] of pending) run(name, args);
      return;
    }
    if (c === "jump") {
      const list = agents();
      const stop = attentionAfter(attentionTargets(list, shared("nix-sidebar.attention")), shared("nix-status.jumpAt"), list.find((a) => a.focused)?.address);
      if (!stop) return;
      const f = focused();
      if (f?.pane) setShared("nix-status.jumpBack", f.pane);
      setShared("nix-status.jumpAt", stop.key);
      if (stop.address) return run("agent.focus", { terminal: stop.address });
      // No live Pi: its row's bucket in the sidebar, then its card (a proposal's: its parent's).
      run("nix-sidebar.status:" + stop.bucket);
      run("nix-sidebar.card-open:" + stop.card);
    } else if (c === "terminal") {
      const ps = panes(), tab = f?.tab;
      const splits = terminalSplitsLive(sharedOld("terminalSplits"), ps);
      const step = terminalSplitStep({ panes: ps, tab, focusedPane: f?.pane, splits });
      if (!step) return;
      if (step.focus) return run("pane.focus", { pane: step.focus });
      // As ⌘⇧W would: asking only when something would be lost.
      if (step.close) return this.closeTarget({ pane: step.close });
      // terminal.open splits the focused pane: the session's first.
      if (step.open.pane !== f?.pane) run("pane.focus", { pane: step.open.pane });
      const before = new Set(ps.map((p) => p.pane));
      run("terminal.open", { place: "down", folder: step.open.cwd || space?.folder });
      // The new pane shows in panes() a moment later, not on return: up to a second for it.
      let added = null;
      for (let i = 0; i < 20 && !added; i++) {
        await cx?.sleep(50);
        added = panes().find((p) => p.tab === tab && p.terminal && !before.has(p.pane));
      }
      setShared("nix-status.terminalSplits", added?.terminal ? { ...splits, [tab]: added.terminal } : splits);
    } else if (c === "back") {
      const pane = sharedOld("jumpBack");
      if (pane && panes().some((p) => p.pane === pane)) run("pane.focus", { pane });
    } else if (c === "dispatch") {
      // A popup from + elsewhere; from a key the pointer could be anywhere, so centered here.
      openOverlay({ mod: "nix-new", kind: "dialog", width: 360, height: 404, props: { space: space?.id, folder: cwd, machine: on } });
    } else if (c === "worktree" || c === "worktrees") {
      openOverlay({ mod: "nix-worktree", kind: "dialog", ...(c === "worktrees" ? { width: 560, height: 480 } : { width: 480, height: 300 }), props: { space: space?.id, folder: cwd, action: c === "worktrees" ? "open" : "new" } });
    } else if (c === "review") {
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
      if (top?.code !== 0) return;
      const root = top.stdout.trim();
      // The diff tab already open for this checkout, else a new one.
      const tab = space?.tabs.find((t) => panes().some((p) => p.tab === t.id && p.mod === "nix-diff" && t.name === "Uncommitted Changes" && sharedOld("diffRoots")?.[t.id] === root));
      if (tab) return run("tab.select", { id: tab.id });
      const before = new Set(space?.tabs.map((t) => t.id));
      run("tab.new", { name: "Uncommitted Changes", mod: "nix-diff", props: { root, on } });
      const added = spaces().find((s) => s.id === space?.id)?.tabs.find((t) => !before.has(t.id));
      if (added) setShared("nix-status.diffRoots", { ...(sharedOld("diffRoots") ?? {}), [added.id]: root });
    } else if (c === "editor") {
      // A GUI editor when one is installed (here only), else Neovim in a tab, on any machine.
      for (const app of on ? [] : ["zed", "zed-preview", "cursor", "code"]) {
        const r = await exec("sh", ["-lc", `command -v "$1" >/dev/null && "$1" "$2"`, "sh", app, cwd]).catch(() => null);
        if (r?.code === 0) return;
      }
      run("tab.new", { name: cwd.split("/").pop(), folder: cwd, argv: ["sh", "-c", 'nvim .; hc kill "$HC_TERMINAL_ID"'] });
    }
  }

  // The key bound to an action, as actually bound (not hardcoded), or null.
  keyOf(action) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === action);
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    return parts ? parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("") : null;
  }

  // The key hints: [[keys, label, action]].
  hints() {
    return [["nix-status.dispatch", "New worktree"], ["nix-status.jump", "Needs you"], ["app.palette", "Commands"]]
      .flatMap(([a, label]) => (this.keyOf(a) ? [[this.keyOf(a), label, a]] : []));
  }

  render() {
    const t = theme();
    const space = spaces().find((s) => s.active);
    const list = agents();
    const needs = list.filter((a) => convUrgent(a.status)).length;
    const done = list.filter((a) => a.status === "done").length;
    const working = list.filter((a) => convBusy(a.status)).length;
    const label = (icon, text) => h_flex().gap(5).items_center().child(svg(ICON(icon)).size(12).flex_none().text_color(t.dim)).child(text);
    // A16/O12: in place of "This computer"; the machine stays beside it when it is another one.
    const f = focused(), ps = panes();
    const step = terminalSplitStep({ panes: ps, tab: f?.tab, focusedPane: f?.pane, splits: sharedOld("terminalSplits") });
    const tip = terminalSplitTip(step, { folder: step?.open?.cwd || space?.folder, machine: space?.machine, key: this.keyOf("nix-status.terminal") });
    const terminal = h_flex().id("terminal").gap(5).items_center().cursor_pointer().tooltip(tip)
      // Its text as bright as the hints' hover while the split is open.
      .when(Boolean(step?.focus || step?.close), (x) => x.text_color(t.foreground))
      .hover((x) => x.text_color(t.foreground)).active((x) => x.opacity(0.7)).on_click(() => run("nix-status.terminal"))
      .child(svg(ICON("terminal")).size(12).flex_none().text_color(t.dim)).child("Terminal");
    const count = (id, n, word, color) => h_flex().id(id).gap(5).items_center().cursor_pointer().text_color(color ?? t.muted)
      .hover((x) => x.opacity(0.75)).active((x) => x.opacity(0.55))
      .on_click(() => this.command("jump")).when(Boolean(color), (el) => el.child(div().size(6).flex_none().rounded(3).bg(color))).child(`${n} ${word}`);
    return h_flex().size_full().px(12).gap(14).items_center()
      // { onWell: true } (islands layouts): no strip of its own, the text sits on the well.
      .when(!props()?.onWell, (el) => el.bg(t.chrome).border_t(1).border_color(t.border))
      // On the well: pushed down so the text sits midway between the islands and the window's bottom.
      .when(Boolean(props()?.onWell), (el) => el.pt(6.5)).text_size(11).text_color(t.muted)
      .child(terminal)
      .when(Boolean(space?.machine), (el) => el.child(label("server", space.machine)))
      .when(Boolean(space?.branch), (el) => el.child(label("git-branch", space.branch)))
      .when(needs > 0, (el) => el.child(count("agents-need", needs, needs === 1 ? "needs you" : "need you", t.blocked)))
      .when(done > 0, (el) => el.child(count("agents-done", done, "done", t.done)))
      .when(working > 0, (el) => el.child(count("agents-working", working, "working")))
      .child(div().flex_1())
      .child(h_flex().gap(14).items_center().text_color(t.dim).children(this.hints().map(([key, text, action]) =>
        h_flex().id(`hint-${action}`).gap(4).items_center().cursor_pointer().hover((x) => x.text_color(t.foreground)).active((x) => x.opacity(0.7)).on_click(() => run(action))
          .child(div().font_medium().text_color(t.muted).child(key)).child(text))));
  }
}
