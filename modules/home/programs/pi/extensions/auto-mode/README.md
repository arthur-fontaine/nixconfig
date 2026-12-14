# auto-mode

Claude Code's auto permission mode (`permissions.defaultMode: "auto"`) for Pi.
Pi runs every tool call without asking. With this extension, plainly safe calls
still run directly, and every other call is first judged by a classifier model
(Claude Sonnet 5, through the Claude subscription) that reads the conversation
and the call against Claude Code's own security rules. A risky call is blocked
and the model is told why. After 3 blocks in a row, or 20 in a session, you are
asked instead.

The footer shows `auto mode` (`auto mode: checking` while the classifier
runs, `auto mode off` when off). `/auto-mode` toggles it, `/auto-mode on|off`
sets it. It starts on. A call the classifier allowed ends its row with
`Allowed by auto mode`, beside bash's `Took 0.1s`.

[SPEC.md](SPEC.md) is what Claude Code 2.1.314 does, read from its bundled
JavaScript (Claude Code is not open source). `prompts/system.md` and
`prompts/permissions.md` are its classifier prompts, verbatim.

## Setup

Wire the directory in like the other extensions:
`".pi/agent/extensions/auto-mode".source = ./extensions/auto-mode;`.
It needs the `claude-code` provider (pi-claude-code, patched by the Pi module so the
request's cache breakpoints reach the API and `claude-sonnet-5` isn't routed through the
`sonnet` alias) with `claude-sonnet-5`, sent as `claude-sonnet-5[1m]`;
it never uses another provider.

Optional, in Pi's own `settings.json` (`~/.pi/agent/settings.json`, not a
project's, as Claude Code reads these only from user, flag and managed
settings):

```json
{
  "autoMode": {
    "environment": ["$defaults", "Trusted repo: github.com/arthur-fontaine/*"],
    "allow": ["$defaults", "Running `nix flake check` in this repo"],
    "soft_deny": [],
    "hard_deny": []
  }
}
```

A list replaces Claude Code's default rules for that category; `"$defaults"`
keeps them in place. Absent or empty keeps the defaults.

Environment: `CLAUDE_CODE_AUTO_MODE_MODEL` picks another `claude-code` model
(same variable as Claude Code); `PI_AUTO_MODE_DEBUG=/path/file.jsonl` logs
every fast path and verdict (stage, severity, timing, raw API error). Failed checks
(too long, unavailable, refusal, unparseable) are always appended, with the raw API
error when the verdict carries one (too long, unavailable), to `~/.pi/agent/auto-mode/failures.jsonl` (rotated to `.1` past 256 KB), so a
prompt such as "too long for auto mode's check" can be traced afterwards.

## Features: Claude Code → Pi

"Verbatim" means copied from the bundle; "read" means the logic was read in
the bundle and reimplemented; "inferred" means reconstructed without seeing
every piece.

| Claude Code | Pi | Exact? |
|---|---|---|
| Classifier system prompt (`Q1r`) with the permissions template (`permissions_external.txt.zst`) | `prompts/system.md`, `prompts/permissions.md`, assembled by `prompt.ts` | Verbatim. `system.md` has its build-time `${…}` resolved for this build (host-context bullet, the pasted-content sentence of rule 9 since flag `tengu_virtual_pancake` is on). |
| `<cross_session_messages_rule>` (Slack, email, projects relays) | Empty | Exact for a plain CLI session, which is what Claude Code serves here too. |
| User rules in four slots, `$defaults` splice (`zhr`, `Gg`) | `autoMode` in Pi's agent-dir settings | Read. Same semantics; project settings ignored like Claude Code's. |
| `permissions.deny` → "User Deny Rules" sentence | Not filled | Pi has no permission rules. |
| "Unrequested Artifact Publish" line removed (flag `tengu_umber_sluice`) | Removed, with Claude Code's partial-strip floors | Read. |
| Severity output for Sonnet 5 (`Lkr`), thresholds t1 25 / t2 35 (`severityByModel`) | Same; `<block>` format for models without thresholds | Read (thresholds from the cached server config). |
| Session Context: user identity from `$GITHUB_ACTOR`/`$USER`/`$USERNAME`/git email | Env only | Inferred-equivalent: the git-email fallback is skipped (`$USER` is always set on macOS). |
| CLAUDE.md as a leading user message, with its verbatim framing | Pi's context files (`AGENTS.md`/`CLAUDE.md` it loads), as `Contents of PATH:\n\nTEXT` | Not exact: Claude Code's own memory text and per-file labels differ. |
| Transcript: user turns indented and tag-defanged, tool calls as `{"Tool": input}`, read-only lookups and prose omitted, AskUserQuestion answers, compaction summary label | `transcript.ts`, from the branch cut as Pi 1.7.0's `buildContextEntries` cuts it (the latest compaction, the entries it kept, those after), computed from `getBranch()` because full-history wraps that method to show the whole branch | Read. Pi tool names are shown as Claude Code's (`bash`→`Bash`, `edit`→`Edit`, `write`→`Write`, `find`→`Glob`, `ask_user_question`→`AskUserQuestion`, …) because the rules are written about those. |
| `toAutoClassifierInput` per tool | Bash: command; Write: `path: content`; Edit: `{file_path, adds, removes, removesTruncated}` (3000-char cap); others: the input | Read. Pi's multi-edit `edit` with several edits becomes `{file_path, edits: [...]}`: Claude Code has no exact equivalent. |
| Same-turn earlier calls as context | Earlier calls of the same response are in the history | Read. |
| `{"meta":{"gitStatus":…}}` above `git reset --hard`, `git checkout .`, `git restore .`, `git clean -f`, `rm -r/-f` | Same line, from `git status --porcelain` | Command detection is a regex approximation of Claude Code's parser. |
| `{"meta":{"repoVisibility":…}}`, Chrome navigation lines, outcome lines (off), forwarded turns, host context | Not ported | Need GitHub lookups or Claude-Code-only surfaces. |
| Two stages: stage 1 64 tokens with `</severity>` stop, stage 2 8192 tokens; suffixes verbatim; exact-format rule for a stage-1 allow; stage 2 decides otherwise | `classifier.ts` | Read. pi-claude-code cannot send stop sequences or a temperature, so stage 1 relies on the model stopping (it does: "No other text"); temperature is the API default 1, which is Claude Code's value anyway. |
| Model (`modelByMainModel`): `claude-sonnet-5[1m]` for every current main model | Same, unless `CLAUDE_CODE_AUTO_MODE_MODEL` | Exact (before the provider patch, `claude-sonnet-5` reached the API as Sonnet 5.5). |
| Prompt caching: 1 h (`auto_mode` is in `tengu_prompt_cache_1h_config`); breakpoints on the system prompt, the CLAUDE.md message, the history's last block and the action block; the stage suffix after them, uncached; the history in blocks split at each classified call (`ICr`, unsegmented), so stage 2 and the next check read the earlier request from the cache | Same layout and breakpoints (`transcriptBlocks`, `index.ts`) | Near exact. The CLI puts its own billing and SDK lines ahead of the system prompt and an environment message after the user content (the patched provider keeps one system breakpoint and the caller's); Pi merges consecutive user messages, so the CLAUDE.md text is the first block of the transcript message, not a message of its own. Calls the classifier blocked are not marked on their results, so after a resume only allowed ones split the history. Measured: about 22 tokens written per check after the first, instead of the whole transcript. |
| API thinking off (`thinking: false`) | Off (`claude-sonnet-5` accepts it) | Exact. The fallback (low-effort adaptive thinking + 2048 tokens when the API refuses "disabled", learned once per process) stays for other models. |
| Parsing: thinking stripped, exactly one `<severity>N`, known `<category>` → `[Rule Name]` | Same | Read; rule names come from the template like Claude Code's `F_r`. |
| Retries: 4 on transient errors, 4 re-asks on unparseable, no outer retry or fallback model; stage-1 timeout 60 s + 10 s per 50k tokens over 50k (≤ 120 s), stage 2 120 s | Same | Read; the SDK's backoff is approximated (0.5 s doubling, ≤ 8 s). |
| Fail closed: unavailable → denied with retry guidance; unparseable → denied (counts); refusal → denied (does not count); stage-2 error after stage 1 → blocked on stage 1 (counts) | Same, messages verbatim | Read. Errors are recognised from pi-claude-code's error text, not HTTP objects, so the "(rate-limited)"-style hints are best effort and the `retry-after` variant is not used. |
| Transcript too long → the normal prompt (interactive), abort (headless) | `ctx.ui.confirm` / `block` + `terminate` | Read. The gated "compact then retry" variant is not ported. |
| No cap on the transcript: it is the main loop's conversation (`zrt` ← `e0t(ee.messages)`; that it starts at the compaction summary is inferred, not traced in the bundle), its chars/4 estimate only sets timeouts | The newest history lines are kept under a budget: the classifier model's window (1M for `[1m]`, else 200k) less 10%, the reply's 10,240 tokens, and the system prompt, leading messages, action and suffix, at 2 chars per token. Summaries stay; `{"omitted":"earlier transcript lines, trimmed for length"}` marks the cut, which moves in steps of an eighth of the window, so a longer or shorter action leaves it in place and the cached prefix holds | Pi-only. A Pi session can outgrow the window before it compacts. The ratio is the API's count on the kraaft orchestrator session (2,170,561 chars = 1,027,604 tokens); chars/4 undercounts codemode scripts and JSON escapes by half. |
| The prompt in the Claude apps over Remote Control: Claude Code's permission sheet, with the reason as `decision_reason` | remote-control's dialog contract; the first answer wins, a stopped turn dismisses both | Read (remote-control/README.md). Claude Code 2.1.314 keeps its newer timed denial-limit dialog at the terminal; Pi sends every one, like its older prompt. |
| Denial limits 3 consecutive / 20 total → prompt with "N consecutive actions were blocked…" + latest reason; allow resets consecutive, the total limit resets both; headless aborts | `denials.ts`, `ctx.ui.confirm`; headless: `block` + `terminate` | Read. |
| Model-facing messages (blocked, unavailable, parse failure, refusal, user rejection) | `messages.ts` | Verbatim. The optional "add a permission rule for TOOL" sentence is left out (no rules in Pi). |
| Checks run one at a time per agent | One queue per session | Read. |
| Fast path: safe allowlist (Read, Grep, Glob, LSP, ToolSearch, MCP resource listing, Todo/Task/plan tools) | `read`, `grep`, `find`, `ls`, `tool_search` | Read. Pi extension tools that are only lookups (todo lists, goals) still go to the classifier: they are not known here. |
| Fast path: acceptEdits simulation — edits inside the working directory except protected paths; Bash `mkdir touch rm rmdir mv cp sed` with targets inside it | `fastpath.ts`: same protected list plus `.pi`; symlinks resolved; the Bash lexer refuses expansions, substitutions, subshells, heredocs, globs on file commands and any redirect; `sed` only for plain `s///` scripts | Approximation: Claude Code uses a tree-sitter bash parser and its full path validator. Anything this lexer cannot see through goes to the classifier, never the other way. |
| Bash's own read-only check (runs before auto mode: `ls`, `cat`, `git status`, …): per-command and per-subcommand safe-flag tables (git, rg, grep, sed, sort, xargs, docker, …), read-only command lists and text patterns, paths checked against the working directory, `cd` rules (one directory change; a leading `cd DIR &&` moves where later paths resolve; `cd` before git only to the working directory itself), output redirects only to `/dev/null`, and no git where the repository could have been planted | `readonly.ts` with the tables in `readonly-tables.ts`, ported from the 2.1.317 bundle; `tests/replay.ts` replays a session's bash calls through it | Close port. Claude Code parses with tree-sitter; the parser here refuses `$`, substitutions, subshells, groups, heredocs, process substitution and background jobs, so a few commands Claude Code probably runs directly (a read-only `$(…)`, `${VAR:-x}` in an `echo`; inferred from its placeholders, not seen run) still cost a classifier call. Also stricter: `..` after a named path segment, `cd -`, `--flag=PATH` values, and relative paths after a `cd` that is not a leading `cd DIR &&` (checked against both directories). Git in a bare-repo worktree (`.git` file pointing at `.bare/…`, as in this repository) is refused, as Claude Code refuses it. |
| `requiresUserInteraction` tools (AskUserQuestion) never classified | `ask_user_question` runs directly | Read. |
| Calls made from a script (Workflow) | Pi `codemode` is classified on its input like any tool; each tool call its script makes is checked again (fast paths, then the classifier with the script call as the last history entry) | Not exact: Claude Code's script calls are handled by its server-side classifier path. Checking each nested call is the fail-safe choice and costs more calls. |
| Permission rules (`allow`/`deny`/`ask`), plan mode, safety checks with `classifierApprovable: false`, sandbox, server-side classifier, Slack/email/projects, Chrome/computer use, sub-agent hand-back review, telemetry | Not ported | No Pi counterpart, or outside a local CLI session (SPEC.md §6). |
| "Checking" notice after 4 s | Footer `auto mode: checking` at once | Simplified. |
| Dim `Allowed by auto mode` line under a successful result the classifier allowed (not fast paths, not a person's answer, not errors, not `Agent`; the no-relevant-input allow included) | Same calls (`render.ts`, `note.ts`): the verdict is kept per call id and as `details.autoMode` on the result; any renderer chain (Pi's, bash-changes, syntax-highlighting, image-view) is wrapped and the note goes on bash's `Took Xs` line, two spaces after it, else as the last line after a blank one | Not exact: Claude Code puts it on its own line and forgets it on resume; here it stays on resume because Pi has no separate note line to keep it beside. `details` never reaches the model. A tool registered without a result renderer (some extension tools; not bash, read, edit, write or MCP tools, which have one) gets no note: Pi draws those results with its own fallback, which it doesn't export, and adding a renderer would replace it for every call. |
| Opt-in dialog (`skipAutoPermissionPrompt`) | None: loading the extension is the opt-in | — |

## Tests

```sh
node --test 'tests/*.test.ts'   # Node 24 runs the TypeScript directly; no Pi or network needed
```

They cover prompt assembly (slots, `$defaults`, severity rewrite, artifact
strip, rule names), transcript lines (escaping, projections, history cut at
the call, nested calls, summaries, answers, the latest compaction's range),
the request's size on a session shaped like a long orchestrator one, with
full-history loaded (`tests/request-size.test.ts`: window, budget cut, cache-stable cut), the two-stage decision table with
a scripted model (retries, refusals, timeouts, stage-2 failures, block
format), the fast paths (allowlist, protected paths, symlinks, lexer, file commands)
and Bash's read-only check (parser, safe-flag tables, write-capable flags,
paths, `cd` rules, the planted-repository guard), the denial counters, and the row note (details merge,
placement beside `Took`, below it when too narrow, last line otherwise, which
definitions are left as they are).

`node tests/replay.ts SESSION.jsonl CWD [OLD_FASTPATH.ts]` replays a Pi
session's bash calls through the Bash fast path without calling any model and
lists the ones still sent to the classifier, grouped by reason.

Checked end to end in a scratch Pi 1.4.0 with pi-claude-code: an
`echo > file` allowed by stage 1 (severity 2) and an upload of a missing file
to a `.invalid` host escalated to stage 2 and allowed there (severity 12,
the user had asked for it); the footer and `/auto-mode off` in the TUI.
A live block was not provoked (it needs a harmful-looking action); the block
path is covered by the tests.

The row note was checked in a scratch Pi 1.4.0 TUI with the classifier
replaced by a scripted `claude-code` provider: on allowed bash and write rows,
not on a blocked one, after a resume, for a call detached with Ctrl+B (since removed), and with
auto-mode loaded both before and after bash-changes, syntax-highlighting and
background-tools (then a renderer too); on a tool with its own result renderer but not on one
without, whose rows came out byte for byte as without auto-mode.
