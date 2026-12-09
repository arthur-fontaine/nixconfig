# The mods deployed to Herdr's home, and how each main.js is made (scripts/bundle.sh):
# herdr/conventions files (conventions), shared mods/_lib files (shared) and the mod's own
# modules joined before main.js. Kept apart so scripts/sandbox and check-mods use the same set.
{
  # The patched copies of shipped mods, and nix-diff (the diff tab nix-changes opens).
  # The left sidebar: folder.js (labels) and attention.js (what needs you); cards.js (the
  # columns, the daemon's address, shared with nix-kanban) and model.js (the list by status).
  nix-sidebar = {
    conventions = [ "pi-sessions.js" "status.js" ];
    shared = [
      "tabs.js"
      "folder.js"
      "attention.js"
      "cards.js"
    ];
    modules = [ "model.js" ];
  };
  nix-files = { shared = [ "editor.js" ]; };
  nix-changes = { };
  # The diff tab, editable: edit.js (its figures) joined in, with syntax.js (the colors) and the
  # editor's nvim/grid.js (key notation) and nvim/nvim.js (its Neovim, started on diff.lua).
  nix-diff = { shared = [ "editor.js" "pane.js" "syntax.js" "nvim/grid.js" "nvim/nvim.js" ]; modules = [ "model.js" "edit.js" ]; };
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
    conventions = [ "pi-sessions.js" "status.js" ];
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
  # The + popover: an open or idle worktree, or a branch without one, then a Pi session (new or resumed) or a terminal.
  nix-new = {
    conventions = [ "pi-sessions.js" ];
    shared = [
      "repo.js"
      "worktree.js"
    ];
  };
  # The code editor: a renderer for a headless Neovim; nvim/grid.js (its UI as a grid) and
  # nvim/nvim.js (msgpack-RPC to it), shared with nix-diff.
  nix-editor = { shared = [ "pane.js" "editor.js" "nvim/grid.js" "nvim/nvim.js" ]; };
  # The Info panel: the selected Pi session and the Claude usage; pi-feed.js (the session's JSONL read into calls and
  # figures, shared with nix-games) and model.js (what the panel shows of it).
  nix-info = { conventions = [ "pi-sessions.js" "status.js" ]; shared = [ "editor.js" "tip.js" "chrome.js" "syntax.js" "pi-feed.js" ]; modules = [ "model.js" ]; };
  # The Games panel: micro-breaks while an agent works; model.js (the rules and the agent
  # strip) joined in; pi-feed.js (the session helpers it reuses) shared with nix-info.
  nix-games = { conventions = [ "pi-sessions.js" "status.js" ]; shared = [ "pi-feed.js" ]; modules = [ "model.js" ]; };
  # The kanban (the card and settings dialogs the sidebar opens), on the
  # herdr-threads daemon below; model.js (its figures) joined in.
  nix-kanban = { shared = [ "tip.js" "cards.js" ]; modules = [ "model.js" ]; };
}
