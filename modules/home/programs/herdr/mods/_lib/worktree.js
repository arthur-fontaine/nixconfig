// What a worktree row does (k31): a click goes there and starts nothing; the worktree's
// orchestrator is started on demand. Pure: it returns the commands to run. nix joins it
// into nix-menu and nix-new (`wt` prefix; its one import is a convention the bundle joins first).
import { CONV_ORCHESTRATOR_RE } from "../../conventions/pi-sessions.js";

// The space the kanban made for a repo: it holds the project orchestrator's tab.
export const isProjectSpace = (space) => (space?.tabs ?? []).some((t) => t.named && /-project-orchestrator$/.test(t.name));

const wtName = (label) => `${String(label).replace(/[^A-Za-z0-9._-]+/g, "-")}-orchestrator`;
// Pi named after the worktree, in its role (herdr/roles/worktree-orchestrator.md, Pi's roles
// extension). kanban/src/herdr.ts starts the project's; tests/roles.test.js keeps both in step.
// The home argument is no longer used; its callers still pass it.
export const WT_ROLE = "worktree-orchestrator";
export const wtArgv = (label, _home) => ["pi", "--name", wtName(label), "--role", WT_ROLE];

// A click: its space as it was left (Herdr shows its last tab); without one, a plain shell.
export function wtClick({ space, path, machine }) {
  return space ? [["space.select", { id: space.id }]] : [["space.new", { folder: path, machine: machine ?? "" }]];
}

// "Orchestrator": the worktree's one if it's there, else a new one (one per worktree: a second
// Pi with the same --name would break @mentions).
export function wtOrchestrator({ space, label, folder, home, machine }) {
  const name = wtName(label), argv = wtArgv(label, home);
  if (!space) return [["space.new", { folder, machine: machine ?? "", tab: name, argv }]];
  // Any worktree orchestrator in the space: its name may be from another folder (a cd, a rename).
  // A project's space (the kanban dispatches to its orchestrator) gets no second one: that one.
  const tabs = (space.tabs ?? []).filter((t) => t.named && CONV_ORCHESTRATOR_RE.test(t.name));
  const tab = tabs.find((t) => !/-project-orchestrator$/.test(t.name)) ?? tabs.find((t) => /-project-orchestrator$/.test(t.name));
  return tab ? [["space.select", { id: space.id }], ["tab.select", { id: tab.id }]]
    : [["space.select", { id: space.id }], ["tab.new", { space: space.id, name, folder, argv }]];
}
