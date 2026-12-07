// The status bar's Terminal (A17, O12): a terminal split under the selected session, in its
// folder. Pure, so `node --test` covers it; nix joins it into nix-status (no imports,
// `terminalSplit` prefix).
//
// splits: { [tab]: terminal }, the split each tab got from the button, by terminal address (a
// pane's id can change as Herdr adopts it after a reload; the address doesn't). Shared state, so
// it outlives a reload; a split closed some other way leaves a record that no longer matches.

// The tab's split pane, when its recorded terminal is still in that tab; else null.
export function terminalSplitOf(panes, tab, splits) {
  const id = splits?.[tab];
  return (id && panes.find((p) => p.terminal === id && p.tab === tab)) || null;
}

// The pane a new split goes under: the focused terminal of the tab unless it is the split, else
// the tab's first terminal (a focused diff or board isn't the session), else its first pane.
// Null for a tab with no pane.
export function terminalSplitHost(panes, tab, focusedPane, split) {
  const own = panes.filter((p) => p.tab === tab && p.pane !== split?.pane);
  return own.find((p) => p.pane === focusedPane && p.terminal) ?? own.find((p) => p.terminal) ?? own[0] ?? null;
}

// What a press does: { open: host } when the tab has no split, { focus: pane } when it has one
// that isn't focused, { close: pane } when the split itself is focused (a toggle from there).
export function terminalSplitStep({ panes, tab, focusedPane, splits }) {
  const split = terminalSplitOf(panes, tab, splits);
  if (split) return split.pane === focusedPane ? { close: split.pane } : { focus: split.pane };
  const host = terminalSplitHost(panes, tab, focusedPane, null);
  return host ? { open: host } : null;
}

// The records whose terminal still has a pane, so closed splits don't pile up in shared state.
export function terminalSplitsLive(splits, panes) {
  const ids = new Set(panes.map((p) => p.terminal).filter(Boolean));
  return Object.fromEntries(Object.entries(splits ?? {}).filter(([, terminal]) => ids.has(terminal)));
}

// The button's tooltip: what a press does, where, and the key when one is bound.
export function terminalSplitTip(step, { folder, machine, key }) {
  const where = [folder && `in ${folder}`, machine && `on ${machine}`].filter(Boolean).join(" ");
  const what = step?.close ? "Close the terminal below the session"
    : step?.focus ? "Go to the terminal below the session"
    : step?.open ? `Open a terminal below the session${where ? `, ${where}` : ""}`
    : "No session to open a terminal under";
  return key ? `${what} (${key})` : what;
}
