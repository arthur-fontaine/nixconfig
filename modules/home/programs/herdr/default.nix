{ config, lib, pkgs, ... }:
let
  # herdr-core (`hc`) runs the Herdr app's terminals and agents; the app (the
  # `herdr-app` cask) won't open without it. Not in Homebrew or nixpkgs, and
  # unrelated to the `herdr` TUI formula. The app finds it on the login
  # shell's PATH and leaves updating a package-managed core to us: bump the
  # version from https://releases.herdr.dev/core/latest.json.
  version = "0.1.18";

  # Since 0.1.18 the core is an app of its own on macOS, Herdr Core.app (so macOS can grant it
  # the local network and the microphone for the programs in its terminals). It wants to run
  # from a complete signed bundle: the bundle is kept whole, and herdr-core and hc are its
  # binary. A core in /nix/store is taken as Nix-managed: the app never updates it, which is
  # why an older one here showed "belongs to nix (update it in your Nix configuration)".
  herdrCore = pkgs.stdenvNoCC.mkDerivation {
    pname = "herdr-core";
    inherit version;
    src = pkgs.fetchurl {
      url = "https://releases.herdr.dev/core/${version}/herdr-core-macos-aarch64.tar.gz";
      hash = "sha256-d9ivCS4lrmUPRCTW2tJ1FPaRahHYB/sHUoWM0nwh5Pw=";
    };
    sourceRoot = ".";
    # A signed release bundle: leave it byte for byte.
    dontFixup = true;
    installPhase = ''
      mkdir -p $out/Applications $out/bin
      cp -R "Herdr Core.app" $out/Applications/
      ln -s "$out/Applications/Herdr Core.app/Contents/MacOS/herdr-core" $out/bin/herdr-core
      ln -s herdr-core $out/bin/hc
    '';
    meta.platforms = [ "aarch64-darwin" ];
  };

  # Herdr rewrites its shipped mods and layouts on every start, so changes live
  # in copies: `nix` is the shipped `main` layout pointing at nix-* copies of
  # its mods (shipped in herdr-app 0.1.11, then patched; each first commit is
  # the shipped file, to diff against after an update).
  # Files are linked one by one: Herdr writes jsconfig.json and .d.ts files
  # into each mod folder, so the folders themselves must stay writable.
  # Herdr refuses an import whose file resolves outside the mod's folder, and
  # every linked file resolves into the store. So a mod split into modules is
  # joined into one main.js here (scripts/bundle.sh, which sandbox and check-mods share):
  # the conventions and shared mods/_lib files it imports, then its own modules, then
  # main.js. Kept apart in the repo so
  # `node --test` runs them.
  bundle = mod: { conventions ? [ ], shared ? [ ], modules ? [ ] }: pkgs.runCommand "herdr-${mod}-main.js" { } ''
    bash ${./scripts/bundle.sh} \
      ${lib.concatMapStrings (f: "convention=${./conventions/${f}} ") conventions} \
      ${lib.concatMapStrings (f: "shared=${./mods/_lib/${f}} ") shared} \
      ${lib.concatMapStrings (f: "module=${./mods/${mod}/${f}} ") modules} \
      main=${./mods/${mod}/main.js} > $out
  '';
  # The mods, and the files joined into each (mods.nix; scripts/sandbox reads it too).
  mods = import ./mods.nix;
  modFiles = lib.listToAttrs (lib.concatLists (lib.mapAttrsToList (mod: o: [
    { name = "herdr-app/mods/${mod}/main.js"; value.source = if o == { } then ./mods/${mod}/main.js else bundle mod o; }
    { name = "herdr-app/mods/${mod}/mod.json"; value.source = ./mods/${mod}/mod.json; }
  ]) mods));

  # The thread registry's daemon and its `herdr-threads` CLI (threads/README.md), with `herdr-kanban`
  # kept as a second name for the same binary: threads started before the rename have it in their brief. TypeScript run as it
  # is by Node 24 (type stripping), so there is no build step: nix only fetches the pnpm
  # dependencies (the MCP SDK) and runs the unit tests.
  # threads/src imports ../../conventions/*.js: conventions/ sits beside threads/ in the source
  # and beside lib/herdr-threads in $out, so the same relative path resolves in both.
  threadsSrc = lib.fileset.toSource {
    root = ./threads;
    fileset = lib.fileset.unions [ ./threads/package.json ./threads/pnpm-lock.yaml ./threads/pnpm-workspace.yaml ./threads/src ./threads/test ];
  };
  threads = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
    pname = "herdr-threads";
    version = "0.1.0";
    src = lib.fileset.toSource {
      root = ./.;
      fileset = lib.fileset.unions [ ./threads/package.json ./threads/pnpm-lock.yaml ./threads/pnpm-workspace.yaml ./threads/src ./threads/test ./conventions ];
    };
    sourceRoot = "source/threads";
    nativeBuildInputs = [ pkgs.nodejs_24 pkgs.pnpm_10 pkgs.pnpmConfigHook pkgs.makeWrapper ];
    pnpmDeps = pkgs.fetchPnpmDeps {
      inherit (finalAttrs) pname version;
      # Only the lockfile matters here: threads/ alone keeps this hash apart from conventions/.
      src = threadsSrc;
      pnpm = pkgs.pnpm_10;
      fetcherVersion = 4;
      hash = "sha256-XoeN3WKVfSi95agvcVF7ZLzAn0TgVxAyqlAZnojS/hQ=";
    };
    doCheck = true;
    # The thread tests make worktrees in scratch repos.
    nativeCheckInputs = [ pkgs.git ];
    checkPhase = ''
      runHook preCheck
      node --test test/*.test.ts
      runHook postCheck
    '';
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib/herdr-threads $out/bin
      cp -R package.json src node_modules $out/lib/herdr-threads/
      mkdir -p $out/lib/conventions
      cp ../conventions/*.js ../conventions/*.json $out/lib/conventions/
      makeWrapper ${pkgs.nodejs_24}/bin/node $out/bin/herdr-threads --add-flags $out/lib/herdr-threads/src/cli.ts
      ln -s herdr-threads $out/bin/herdr-kanban
      runHook postInstall
    '';
    meta.mainProgram = "herdr-threads";
  });

  merge = import ../../lib/merge-json.nix { inherit pkgs; };
  closeKeys = {
    "cmd-w" = "my-status.close-tab";
    "cmd-shift-w" = "my-status.close-pane";
  };
  json = pkgs.formats.json { };
  home = "${config.xdg.configHome}/herdr-app";

  # Herdr rewrites both files itself (Settings, zoom keys, mods' shared state),
  # so only these keys are merged in.
  settings = {
    font_size = 12;
    font_ligatures = false;
    minimum_contrast = 1;
    sounds.enabled = true;
  };
  # Keys for the nix-* mods, on cmd (terminals never get it, so nothing is
  # taken from typing) except ⌃⇧S, which a terminal no longer receives. my-status
  # is always shown, so it runs them.
  keys.global = {
    # Pick a worktree or branch, then resume one of its Pi sessions or start in it (my-launcher).
    "cmd-shift-n" = "my-status.resume";
    # A quick thread: no project, no worktree.
    "ctrl-shift-n" = "my-threads.quick";
    "cmd-j" = "my-status.jump";
    "cmd-shift-j" = "my-status.back";
    "cmd-shift-b" = "my-status.worktrees";
    "cmd-shift-r" = "my-status.review";
    "cmd-shift-o" = "my-status.editor";
    # ⇧ as in "find in the project"; ⌘F stays find-in-file for the editor.
    "cmd-shift-f" = "my-threads.filter";
    # The terminal split under the session (the status bar's Terminal).
    "ctrl-shift-s" = "my-status.terminal";
  };
  # ⌘W and ⌘⇧W close as the × do: asking only when something would be lost (my-status).
  # Per layout, so a layout without my-status keeps Herdr's own close.
  keys."layout:nix" = closeKeys;
  keys."layout:nix-islands-b" = closeKeys;
  shared = {
    # Islands "Handle": the panes, sidebar and panel as islands on a neutral well (k31).
    # nix.json stays deployed beside it, the layout it was made from.
    layout = "nix-islands-b";
    # The Files and Changes panels the tab bar offers (picked in the welcome).
    "workspace.panels" = [ "changes" "files" "info" "games" ];
  };

  # The local daemons' ports, set here once and passed to each as its env (the code's
  # defaults are the same numbers; the mods' side still names 7741 and 7742, see
  # mods/_lib/nvim/nvim.js and mods/_lib/cards.js). 7743 is the bridge's HTTP side (port + 2).
  ports = { bridge = 7741; threads = 7742; threadsMcp = 7744; };
  # A launchd agent's PATH: its own entries first, then the system's.
  daemonPath = own: lib.concatStringsSep ":" (own ++ [
    "/etc/profiles/per-user/${config.home.username}/bin"
    "/run/current-system/sw/bin"
    "/nix/var/nix/profiles/default/bin"
    "/opt/homebrew/bin"
    "/usr/local/bin"
    "/usr/bin"
    "/bin"
    "/usr/sbin"
    "/sbin"
  ]);
in
{
  nixconfig.sync = {
    herdr-settings = {
      method = "json-merge";
      managed = settings;
      live = "~/.config/herdr-app/settings.json";
      repo = "modules/home/programs/herdr/default.nix (settings)";
      ignore = [ "^zoom$" ];
    };
    herdr-keys = {
      method = "json-merge";
      managed = keys;
      live = "~/.config/herdr-app/keys.json";
      repo = "modules/home/programs/herdr/default.nix (keys)";
      # Herdr's own defaults, written on first start.
      ignore = [ "^global\\." "^terminal(\\.|$)" ];
    };
    herdr-shared = {
      method = "json-merge";
      managed = shared;
      live = "~/.config/herdr-app/shared.json";
      repo = "modules/home/programs/herdr/default.nix (shared)";
      # Mods' own state: onboarding, colors, sidebar width, list sorting.
      ignore = [ "^frame\\." "^space\\.colors" "^sidebar\\." "^agents\\." "^nix-spaces\\." "^nix\\." "^nix-kanban\\." "^my-card\\."
        # my-diff, my-editor and my-threads: open file, focus, forgotten repos.
        "^my-diff\\." "^my-editor\\." "^my-threads\\." "^my-status\\."
        # and their old names: a key keeps its nix-* name in shared.json until its mod writes it again.
        "^nix-diff\\." "^nix-editor\\." "^nix-sidebar\\." "^nix-status\\." ];
    };
  };

  home.packages = [ herdrCore threads ];

  # A running Herdr keeps shared.json in memory and saves it on its next
  # change: quit Herdr before `rebuild` for the shared keys to stick.
  home.activation.herdrSettings = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    ${merge (json.generate "herdr-settings.json" settings) "${home}/settings.json"}
    ${merge (json.generate "herdr-shared.json" shared) "${home}/shared.json"}
    ${merge (json.generate "herdr-keys.json" keys) "${home}/keys.json"}
  '';

  # The roles Herdr starts Pi in (pi --role <name>, Pi's roles extension), and the hc
  # templates that start them: `hc run worker "<task>"`.
  nixconfig.pi.rolePaths = [ "${./roles}" ];

  # What Herdr needs of Pi, added to Pi's extensions: hc's messages go to the agent, and the
  # terminal's pi.session label with the hc parent noted in the session.
  nixconfig.pi.extensions = {
    hc-inbox = ./pi-adapters/hc-inbox;
    hc-session-label = ./pi-adapters/hc-session-label;
  };

  xdg.configFile = modFiles // {
    "herdr-core/templates/worker.md".source = ./roles/templates/worker.md;
    "herdr-app/layouts/nix.json".source = ./layouts/nix.json;
    # The layout's light and dark themes.
    "herdr-app/themes/nix-light.json".source = ./themes/nix-light.json;
    "herdr-app/themes/nix-dark.json".source = ./themes/nix-dark.json;
    "herdr-app/layouts/nix-islands-b.json".source = ./layouts/nix-islands-b.json;
    # nix-islands-b's: the nix themes plus the well's color.
    "herdr-app/themes/nix-islands-b-light.json".source = ./themes/nix-islands-b-light.json;
    "herdr-app/themes/nix-islands-b-dark.json".source = ./themes/nix-islands-b-dark.json;
    # my-editor's backend: the config `nvim --embed` starts with.
    "herdr-app/my-editor/init.lua".source = ./my-editor/init.lua;
    # my-diff's backend: init.lua without language servers, and the live diff of each file.
    "herdr-app/my-editor/diff.lua".source = ./my-editor/diff.lua;
    # Its code colors: Ayu, as in Zed and Ghostty (init.lua puts it on the runtimepath).
    "herdr-app/my-editor/ayu".source = pkgs.vimPlugins.neovim-ayu;
    # The same files at the old path: an nvim started before the rebuild still reads its init.lua
    # from nix-editor/. Dropped once no such nvim can be running.
    "herdr-app/nix-editor/init.lua".source = ./my-editor/init.lua;
    "herdr-app/nix-editor/diff.lua".source = ./my-editor/diff.lua;
    "herdr-app/nix-editor/ayu".source = pkgs.vimPlugins.neovim-ayu;
  };

  # The process bridge mods reach over 127.0.0.1: a mod can open sockets but not start
  # a long-running process with its stdio attached. Run by the login shell, so it finds the user's node, nvim and language
  # servers on their PATH; nothing is installed for them.
  launchd.agents.herdr-process-bridge = {
    enable = true;
    config = {
      # mise is activated in the interactive shell only (a login shell has no node and no
      # language servers), so the bridge runs on mise's node shim with that shell's PATH.
      ProgramArguments = [ "${config.home.homeDirectory}/.local/share/mise/shims/node" "${./process-bridge/bridge.js}" ];
      EnvironmentVariables = {
        PATH = daemonPath [ "${config.home.homeDirectory}/.local/share/mise/shims" ];
        HERDR_PROCESS_BRIDGE_PORT = toString ports.bridge;
      };
      RunAtLoad = true;
      KeepAlive = true;
      StandardErrorPath = "${config.home.homeDirectory}/Library/Logs/herdr-process-bridge.log";
    };
  };

  # The thread registry's daemon: the local API the my-card mod reads, the scheduler
  # that starts To-do cards as threads, and MCP on the LAN when enabled from
  # Herdr. Its PATH reaches hc, herdr-app, pi, git, dns-sd and vm_stat.
  launchd.agents.herdr-threads = {
    enable = true;
    config = {
      ProgramArguments = [ "${threads}/bin/herdr-threads" "daemon" ];
      EnvironmentVariables = {
        PATH = daemonPath [ "${config.home.homeDirectory}/.local/bin" ];
        HERDR_THREADS_PORT = toString ports.threads;
        HERDR_THREADS_MCP_PORT = toString ports.threadsMcp;
      };
      RunAtLoad = true;
      KeepAlive = true;
      StandardOutPath = "${config.home.homeDirectory}/Library/Logs/herdr-threads.log";
      StandardErrorPath = "${config.home.homeDirectory}/Library/Logs/herdr-threads.log";
    };
  };

  # The Claude usage Herdr's Info panel shows: a tick every minute reads the latest turn's
  # usage back from Pi's session files, then polls the account when the usage is 10 min stale
  # and no wait is pending (claude-usage/README.md). Its state is ~/.local/state/herdr.
  launchd.agents.herdr-claude-usage = {
    enable = true;
    config = {
      ProgramArguments = [ "${pkgs.nodejs_24}/bin/node" "${./claude-usage}/idle.ts" ];
      StartInterval = 60;
      RunAtLoad = true;
      StandardErrorPath = "${config.home.homeDirectory}/Library/Logs/herdr-claude-usage.log";
    };
  };

  # The usage and its attempt, from where Pi's sessions kept them (~/.pi/agent) to Herdr's own
  # state. Only into a missing file: a later rebuild must not put an old file back over the
  # agent's newer one.
  home.activation.herdrClaudeUsageState = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    old="$HOME/.pi/agent"
    new="$HOME/.local/state/herdr"
    $DRY_RUN_CMD mkdir -p "$new"
    for f in claude-usage.json claude-usage.poll.json; do
      if [ -f "$old/$f" ] && [ ! -e "$new/$f" ]; then
        $DRY_RUN_CMD cp "$old/$f" "$new/$f"
      fi
    done
  '';

  # The icons every mod draws from. Copied, not linked: Herdr draws an svg only
  # when it is a real file in its home (a link into the store shows nothing).
  home.activation.herdrIcons = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    rm -rf "${home}/mods/my-workspace-chrome/icons"
    mkdir -p "${home}/mods/my-workspace-chrome/icons"
    cp ${./mods/my-workspace-chrome/icons}/*.svg "${home}/mods/my-workspace-chrome/icons/"
    chmod u+w "${home}/mods/my-workspace-chrome/icons/"*.svg
  '';

  # The mods were nix-*: their local storage is copied to the new names and the old mod
  # folders cleared (scripts/migrate-mod-names, which scripts/sandbox runs too).
  # The storage first, before the links change: a running Herdr reloads a renamed mod as soon as
  # it is linked, and would start its data/<new>/ before the copy.
  home.activation.herdrRenamedModsData = lib.hm.dag.entryBetween [ "linkGeneration" ] [ "writeBoundary" ] ''
    $DRY_RUN_CMD bash ${./scripts/migrate-mod-names} "${home}" data
  '';
  home.activation.herdrRenamedMods = lib.hm.dag.entryAfter [ "writeBoundary" "linkGeneration" "herdrIcons" ] ''
    $DRY_RUN_CMD bash ${./scripts/migrate-mod-names} "${home}" mods
  '';
}
