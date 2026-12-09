# The mods deployed to Herdr's home, and how each main.js is made (scripts/bundle.sh):
# herdr/conventions files (conventions), shared mods/_lib files (shared) and the mod's own
# modules joined before main.js. Kept apart so scripts/sandbox and check-mods use the same set.
{
  # The patched copies of shipped mods, and nix-diff (the diff tab nix-changes opens).
  # The left sidebar: folder.js (labels) and attention.js (what needs you); nix-kanban's
  # model.js (its columns, the daemon's address) and model.js (the list by status) joined in.
  nix-sidebar = {
    conventions = [ "pi-sessions.js" ];
    shared = [
      "tabs.js"
      "folder.js"
      "attention.js"
    ];
    modules = [ "../nix-kanban/model.js" "model.js" ];
  };
  nix-files = { shared = [ "editor.js" ]; };
  nix-changes = { };
  # The diff tab, editable: edit.js (its figures), and the editor's grid.js (key notation) and
  # nvim.js (its Neovim, started on diff.lua) joined in.
  nix-diff = { shared = [ "editor.js" "pane.js" ]; modules = [ "model.js" "syntax.js" "edit.js" "../nix-editor/grid.js" "../nix-editor/nvim.js" ]; };
  nix-worktree = { shared = [ "repo.js" ]; };
  nix-menu = {
    conventions = [ "pi-sessions.js" ];
    shared = [
      "worktree.js"
    ];
  };
  nix-tabs = {
    conventions = [ "pi-sessions.js" ];
    shared = [
      "tabs.js"
      "sidebar.js"
    ];
  };
  nix-status = {
    conventions = [ "pi-sessions.js" ];
    shared = [
      "worktree.js"
      "close.js"
      "terminal.js"
      "attention.js"
    ];
  };
  nix-pane = {
    shared = [
    ];
  };
  nix-head = {
    shared = [
      "sidebar.js"
    ];
  };
  # The + popover: an open or idle worktree, or a new one, then Pi or a terminal.
  nix-new = {
    conventions = [ "pi-sessions.js" ];
    shared = [
      "repo.js"
      "worktree.js"
    ];
  };
  # The code editor: a renderer for a headless Neovim; grid.js (its UI as a grid) and
  # nvim.js (msgpack-RPC to it) joined in.
  nix-editor = { shared = [ "pane.js" "editor.js" ]; modules = [ "grid.js" "nvim.js" ]; };
  # The Info panel: the selected Pi session and the Claude usage; model.js (the figures) joined in.
  nix-info = { conventions = [ "pi-sessions.js" ]; shared = [ "editor.js" "tip.js" "chrome.js" ]; modules = [ "model.js" "../nix-diff/syntax.js" ]; };
  # The Games panel: micro-breaks while an agent works; model.js (the rules and the agent
  # strip) joined in, after nix-info's model.js (the session helpers it reuses).
  nix-games = { conventions = [ "pi-sessions.js" ]; modules = [ "../nix-info/model.js" "model.js" ]; };
  # The kanban (the card and settings dialogs the sidebar opens), on the
  # herdr-kanban daemon below; model.js (its figures) joined in.
  nix-kanban = { shared = [ "tip.js" ]; modules = [ "model.js" ]; };
}
