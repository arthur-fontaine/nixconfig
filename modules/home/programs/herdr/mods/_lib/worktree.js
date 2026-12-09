// What a worktree row does (k31): a click goes there and starts nothing. Pure: it returns the
// commands to run. nix joins it into my-menu and my-launcher (`wt` prefix).

// A space the kanban made for a repo, before E25: it holds a project orchestrator's tab. Those
// spaces stay open until closed; my-launcher keeps them out of its list of open worktrees.
export const isProjectSpace = (space) => (space?.tabs ?? []).some((t) => t.named && /-project-orchestrator$/.test(t.name));

// A click: its space as it was left (Herdr shows its last tab); without one, a plain shell.
export function wtClick({ space, path, machine }) {
  return space ? [["space.select", { id: space.id }]] : [["space.new", { folder: path, machine: machine ?? "" }]];
}
