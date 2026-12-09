# Syncing config

The repo is the source of truth. `rebuild` pushes it to the Mac.
Nothing pushes the other way. When you change a setting in an app, copy that
change back into the repo by hand, or the next `rebuild` reverts it.

## How each program is managed

| Method | What it means | Programs |
| --- | --- | --- |
| Symlink | The live file points into the Nix store. It is read-only. Edit the repo, then `rebuild`. | Ghostty, Karabiner, zsh, Pi, Mise, git, gh, Neovim, ssh, Llama model overrides |
| Copy | `rebuild` copies the file and leaves it writable. The app can edit it. `rebuild` resets it. | Zed, Claude Code, 1Password SSH agent |
| Merge | `rebuild` merges the listed keys into a file the app also writes. Keys the module does not list are left alone. | Codex, OpenLogi, Claude desktop, Claude Code MCP servers, Mixologist, Herdr |
| macOS defaults | `rebuild` writes the listed keys with `defaults import`. Keys the module does not list are left alone. | Droppy, Smallcast Beta, Some Browser, Keka, AirBattery, BetterDisplay, ProtonVPN, DigUp, screenshots, system settings |

## Find what changed

```sh
scripts/config-drift.py
```

It compares every managed file and defaults domain with the live Mac and
names the repo file to edit. `changed` means the live value differs from the
repo. `unmanaged` lists live keys the repo does not set yet, minus the app
state each module ignores. Exit status is 1 when anything changed.

Each module registers what it manages in `nixconfig.sync` (see
`modules/home/lib/default.nix`). A new module needs an entry there to be
covered.

In Claude Code, the repo's `sync-config` skill walks through the whole loop.

## The loop

1. Change the setting in the app.
2. Run `scripts/config-drift.py` and copy the change into the module it names (see the program sections below).
3. Commit and push.
4. Run `rebuild`.
5. Restart the app if it did not pick the change up.

## Zed

Live files: `~/.config/zed/settings.json` and `~/.config/zed/keymap.json`.
Repo files: `modules/home/programs/zed/`.

```sh
cp ~/.config/zed/settings.json ~/.config/zed/keymap.json modules/home/programs/zed/
git diff modules/home/programs/zed
```

Review the diff before you commit. Zed writes extension lists and language
server state into `settings.json`. Keep what you want. Drop the rest.

Extensions are declared in `auto_install_extensions` in `settings.json`. Zed
installs any listed extension that is missing on startup. When you install a
new extension, add its ID there (the folder name under
`~/Library/Application Support/Zed/extensions/installed/`). The
`zed-extensions` drift entry compares that folder with the list, so an
extension installed from Zed's UI shows up as `changed`.

## Claude Code

Repo module: `modules/home/programs/claude/default.nix`.

| Live file | How it is managed |
| --- | --- |
| `~/.claude/settings.json` | Generated from the Nix attribute set in the module. Port changes by hand. `rebuild` uninstalls user-scope plugins that `enabledPlugins` does not list, so declare a plugin there to keep it. |
| `~/.claude/CLAUDE.md`, `rules/`, `skills/` | Copied from the files next to the module. Copy edits back. |
| `~/.claude/skills/<mod>/` | Mods outside a marketplace, from `localMods` in the module. `rebuild` replaces each folder whole. `cache-timer` and `image-view` (a copy of claude-image-view that also draws in Zed) live in `mods/` next to the module; `cache-warmer` is pinned upstream. |
| `~/.claude.json` | Claude Code's own state. Only the `mcpServers` entries the module lists are managed. Other servers you add with `claude mcp add` survive. |
| `~/.claude/settings.local.json` | Not managed. Local only. |

To sync a setting you changed with `/config` or by toggling a plugin:

```sh
managed=$(grep -ho '/nix/store/[^ "]*claude-settings.json' \
  ~/.local/state/home-manager/gcroots/current-home/activate | head -1)
diff <(jq -S . "$managed") <(jq -S . ~/.claude/settings.json)
```

Lines marked `>` are local changes. Copy the keys you want to keep into the
`settingsJson` set in the module.

To sync a file you edited under `~/.claude/`:

```sh
cp ~/.claude/CLAUDE.md modules/home/programs/claude/CLAUDE.md
```

To keep an MCP server you added with `claude mcp add`, move it into
`mcpServersJson`. Put tokens in `~/.config/.env` and reference them as
`${VAR}`. Never write a token into the module.

## Droppy

Domain: `iordv.Droppy`. Repo module: `modules/home/programs/droppy/default.nix`.

Droppy's Settings > Export writes the same domain. You do not need the export
file. Read the live values instead:

```sh
defaults read iordv.Droppy <key>
defaults export iordv.Droppy - | plutil -p -
```

Rules for the module:

- Copy the key and value as the app stores them. Booleans, integers, reals, strings, and lists map to Nix directly.
- Some keys hold JSON text, for example `customShelfWidgets` and `meetingControls_actionOrder`. Write them with `builtins.toJSON`.
- Do not add license, trial, cache, `didMigrate*`, permission flags, or ids that name this Mac. The repo is public.

## Smallcast Beta

Domain: `com.smallcast.app.beta`. Repo module: `modules/home/programs/smallcast/default.nix`.

```sh
defaults read com.smallcast.app.beta
```

Rules for the module:

- Scalar keys go in `targets.darwin.defaults`.
- Hotkeys are JSON text. Write them with `builtins.toJSON`.
- Keys the app stores as `data` (`aiConnections`, `aiDefaultModel`, `extensionAppearances`) go in the `dataKeys` set, which feeds `nixconfig.defaultsData`. The activation step writes them with `defaults write -data`.
- Extensions and their preferences live in `~/Library/Application Support/com.smallcast.app.beta/`. They are not managed.

## Some Browser

Domain: `dev.somebrowser.browser`. Repo module:
`modules/home/programs/somebrowser/default.nix`.

Each setting is a `setting.<key>` key holding JSON data, so it goes in
`nixconfig.defaultsData`. The app stores a setting only while it differs from
its default, and reads settings at launch: restart it after `rebuild`.
Per-site settings and the session in `~/Library/Application Support/Some Browser`
are not managed.

Installed extensions are listed by id in
`modules/home/programs/somebrowser/extensions.jsonc`. The
`somebrowser-extensions` drift entry compares that list with the extension
folders in `Engine/cef-chrome/Default/Extensions`, so an extension installed
from the Web Store shows up as `changed`. `rebuild` does not install them.

Keyboard shortcut remaps are not saved by the app yet, so there is nothing to
sync: they reset when it quits.

## Mixologist

File: `~/.config/mixologist/settings.json`. Repo module:
`modules/home/programs/mixologist/default.nix`.

The module sets all three keys (`hidingMethod`, `hiddenApps`,
`hiddenAppleItems`), so `rebuild` replaces what you set in the app. Mixologist
applies the file as soon as it changes and rewrites it whenever you change a
setting, so no restart is needed. `hiddenApps` holds bundle ids: Mixologist
hides every item an app shows. The list started as the apps Bartender 7 hid.

## Herdr

Folder: `~/.config/herdr-app`. Repo module: `modules/home/programs/herdr/`.

| Live file | How it is managed |
| --- | --- |
| `settings.json` | Merge: font size, contrast, sounds. Settings and the zoom keys write it. |
| `shared.json` | Merge: the shown layout (`nix`) and the Files/Changes panels (`workspace.panels`). The rest is mods' state. Herdr holds it in memory, so quit Herdr before `rebuild`. |
| `keys.json` | Merge: the `nix-status.*` keys below. Herdr's defaults stay. |
| `layouts/nix.json`, `mods/nix-*/` | Symlinks. Copies of Herdr's `main` layout and its mods, patched (each mod's first commit is the shipped file, to diff against after a Herdr update), plus `nix-diff` and `nix-new`. Mods split into modules (`mods/_lib/`, `nix-diff/model.js`…) are joined into one `main.js` by the module, since Herdr won't import across folders. |
| `layouts/.state/` | Not managed: clicks on the shipped layouts. Port a click you want to keep into `layouts/nix.json`. |

What the `nix` layout adds to Herdr's `main`:

- Worktrees follow the repo's convention (`mods/_lib/repo.js`): beside a bare clone (`repo/.bare`, as `git bclone`), else where the repo's worktrees already are, else `~/.herdr/worktrees`. A branch on origin is tracked, a new one starts from origin's default branch, and removing one can delete its branch (checked when merged) and prunes.
- One sidebar on the left (`nix-sidebar`): repos, their worktrees, each worktree's tabs (agents by their Pi session name), what needs you pinned on top, a filter, and each repo's worktrees without a space folded under it.
- New worktrees are the registry's: a thread's card makes its own (+ on an Idle repo row, ⌃⇧N for a quick thread with none). ⌘⇧N picks a worktree or a branch without one, then resumes a Pi session or starts one in it; + on a worktree does the same there.
- Files opens a file in Neovim in its own tab. Changes is laid out like Zed's git panel, with the branch's PR or MR (`gh`/`glab`), and opens diffs in the middle (`nix-diff`).

| Key | Does |
| --- | --- |
| ⌘⇧N | Pick a worktree or branch, then resume a Pi session or start in it |
| ⌃⇧N | A quick thread: a question, no project, no worktree |
| ⌘J / ⌘⇧J | The agent that needs you (blocked, then done) / back |
| ⌘⇧B | Open a worktree (local, or a branch on origin) |
| ⌘⇧R | The diff of the focused checkout |
| ⌘⇧O | The focused checkout in Zed (else another GUI editor, else Neovim) |

Test a change without touching the live config: `scripts/herdr-dev.sh start`
opens a second Herdr window whose mods are linked from the build as `rebuild`
links them. Spaces live in herdr-core, which both windows share: close any you
open there. `scripts/herdr-dev.sh stop` closes it. Tests: `node --test` in
`mods/_lib` and `mods/nix-diff`.

## Keka, AirBattery, BetterDisplay, ProtonVPN

Plain defaults domains, one module each under `modules/home/programs/`:
`com.aone.keka`, `com.lihaoyun6.AirBattery`, `pro.betterdisplay.BetterDisplay`,
`ch.protonvpn.mac`.

- BetterDisplay keys named `<setting>@Display:<tag>` are tied to displays this Mac has seen. Only app-wide keys are managed.
- ProtonVPN stores per-account settings under keys suffixed with the account email. Those stay out of the repo.
- Keka's archive file associations live in `modules/darwin/core/defaults/archives.nix`.
- Keka and ProtonVPN are sandboxed: their prefs live in `~/Library/Containers/<domain>/`, which macOS only lets a terminal read with access to other apps' data. Without it, the drift report says the domain is unreadable.

## Llama

Repo module: `modules/home/programs/llama/default.nix`. It lists the models
to keep, and `rebuild` downloads any missing file into the Hugging Face cache
(`~/.cache/huggingface/hub`), where Llama.app finds it. Install a model in the
app to try it, then add it to `models` (with its `mmproj-`/`mtp-` files) to
keep it. Models removed from the list stay on disk: delete them in the app.

Per-model llama.cpp options go in the module's `settings`, which become
`~/.config/llama/models.user.ini` (read-only). The app's own `models.ini` is
regenerated on every launch and is not managed.

Smallcast uses the server at `localhost:9931` and names models by their
`repo:QUANT` id.

`modules/darwin/llama-cpp.nix` swaps in Homebrew's `llama.cpp` (for decision
models) while the installed Llama.app is `appVersion`. `rebuild` upgrades the
formula, so it tracks the latest llama.cpp release with nothing to bump. Once
the app updates, the next `rebuild` goes back to the app's own build; check
whether the new version's pin has what you need, and bump `appVersion` if not.

## Claude desktop

Repo module: `modules/home/programs/claude-desktop/default.nix`. Merged into
`~/Library/Application Support/Claude/claude_desktop_config.json`. Only
`preferences` keys are managed. The rest is state keyed by account and device.

## Neovim

Repo module: `modules/home/programs/neovim/`. `~/.config/nvim/init.lua` is
symlinked; plugins, tree-sitter parsers and language servers come from
nixpkgs (`~/.local/share/nvim/site/pack/nix`), so there is no plugin manager
and no lockfile. Bump them with `nix flake update`.
Its theme is built from the terminal's own colors (asked at startup, cached in
`~/.local/state/nvim/terminal-palette.json`), so it matches Herdr and Pi.

## ssh and the 1Password SSH agent

`~/.ssh/config` comes from `modules/home/programs/ssh/default.nix`. It
includes `~/.ssh/config.local`, which is not managed: put hosts that do not
belong in a public repo there.

`~/.config/1Password/ssh/agent.toml` comes from
`modules/home/programs/onepassword/default.nix`. Git commit signing goes
through this agent, so check `ssh-add -l` against the agent socket after
changing the vault list.

## Not managed

- Settings synced to an account: Spotify, Discord, Chrome, Figma, Notion, Linear, Teams, WhatsApp, ChatGPT.
- Apps with only window state: DataGrip, Cyberduck, HTTPie, OrbStack (its VM settings change with `orb config set`).
- Smallcast quicklinks and extensions, which live in SQLite and `~/Library/Application Support/com.smallcast.app.beta/`.
- The Dock's app list.

## Homebrew apps

Add or remove a cask in `modules/darwin/homebrew/casks-*.nix`, then `rebuild`.
`rebuild` removes apps that are installed by Homebrew but no longer listed.
Apps that Homebrew does not ship get a cask in `Casks/` at the repo root. See
`modules/darwin/homebrew/README.md`.
