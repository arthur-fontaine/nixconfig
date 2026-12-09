// Opening a file in the editor (my-editor), for the panels. There is one editor and every
// file opens in it, as a tab of its own tab strip (or beside the current one with `side`):
// two live my-editor views crash Herdr (its script runtime frees one view's objects while
// it still draws them), so a second editor tab is never made while one exists.
// `h` is the herdr module (spaces, panes, run, shared, notify): nix joins this
// file into each mod's main.js, where those are already imported.

export function openInEditor(h, file, { line = null, side = false } = {}) {
  const here = h.spaces().find((s) => s.active);
  if (!here) return;
  const name = file.split("/").pop();
  // This space's editor first: tabs from before there was one editor can still be around.
  const editors = h.panes().filter((p) => p.mod === "my-editor");
  const pane = editors.find((p) => here.tabs.some((t) => t.id === p.tab)) ?? editors[0];
  const space = pane && h.spaces().find((s) => s.tabs.some((t) => t.id === pane.tab));
  if (pane && space && space.id !== here.id && !(h.shared("my-editor.state") ?? h.shared("nix-editor.state"))?.modified) {
    // Nothing unsaved over there: the editor moves here.
    h.run("tab.close", { id: pane.tab, confirmed: true });
  } else if (pane) {
    // A mod's command only reaches a shown copy of it (a hidden tab's mod isn't loaded: the
    // command is dropped), so the tab is shown first.
    h.run("tab.select", { id: pane.tab });
    h.run(gotoCommand(file, line, side));
    if (space && space.id !== here.id) {
      h.notify({ title: `${name} opened in ${space.name}`, body: "The editor there has unsaved changes.", level: "info" });
    }
    return;
  }
  h.run("tab.new", { name, mod: "my-editor", props: { file, ...(line ? { line } : {}) } });
}

// The order to my-editor: a command of its own, not a shared value (line 0: none).
export function gotoCommand(file, line, side) {
  return `my-editor.goto${side ? "-side" : ""}:${file}:${line ?? 0}`;
}

// What my-editor got ("goto:<file>:<line>" or "goto-side:…"); the file may hold colons.
export function parseGoto(command) {
  const m = /^goto(-side)?:(.+):(\d+)$/.exec(command);
  return m && { file: m[2], line: Number(m[3]), side: Boolean(m[1]) };
}
