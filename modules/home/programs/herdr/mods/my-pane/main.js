// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, spaces } from "herdr";
import { convIsDispatcher } from "../../conventions/thread.js";

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// The folder's name only: the sidebar already shows where it sits.
const ICON = (n) => `mods/my-workspace-chrome/icons/${n}.svg`;

function folder(cwd) {
  if (!cwd) return "";
  return cwd === home() ? "~" : cwd.replace(/\/+$/, "").split("/").pop();
}

export default class Pane extends View {
  init() { this.hovered = false; }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .size(24)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(6)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).active((s) => s.bg(t.selected))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(ICON(icon)).size(12));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    // A mod pane (a board, a diff) has its folder name as title: its tab's name says what it shows.
    const tab = p.mod ? spaces().flatMap((s) => s.tabs ?? []).find((x) => x.id === p.tab) : null;
    const name = ((p.program?.agent || p.program?.shell) && p.program.name) || (tab?.named && tab.name) || p.title || p.program?.name || "shell";
    // The program's icon (the dispatcher's, the paper plane); Pi's keeps the tile's focused/muted colors.
    const pic = icon(p.app === "pi" && convIsDispatcher(p.cwd, home()) ? { icon: ICON("send"), tint: true } : p.program, 14, p.app === "pi" ? (p.focused ? t.foreground : t.muted) : t.dim);
    const st = p.status;
    const pane = p.pane;
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .cursor_pointer()
      .hover((s) => s.bg(t.chrome))
      .active((s) => s.bg(t.hover))
      .border_b(1)
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { if (hovered !== this.hovered) { this.hovered = hovered; cx.notify(); } })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).text_color(p.focused ? t.foreground : t.muted).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(st === "working", el => el.child(svg(ICON("loader")).size(12).flex_none().text_color(t.working).spin(900)))
      // The status vocabulary: a 6px dot, no word.
      .when(st === "blocked" || st === "done", el => el.child(div().size(6).flex_none().rounded(3).bg(t[st])))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "x", `my-status.close-pane:${pane}`, {})));
  }
}
