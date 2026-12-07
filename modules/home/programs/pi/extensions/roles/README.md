# roles

`pi --role <name>` runs a session in a role. A role is a markdown file in one of the folders
listed in the `roles.paths` setting: its frontmatter sets the model, the effort (thinking
level), the tools it may use (an allow-list, globs with `*`; or only exclusions, `[!edit, !write]`), the advisor (`off` or a model)
and the context at which to compact (`compactAt: 100k`); its body is the instruction.

| What | How |
|---|---|
| Model, effort | `pi.setModel`, `pi.setThinkingLevel` at `session_start` (`/new` included); a `--model` on the command line wins over the role's |
| Tools | `pi.setActiveTools` to the allowed ones, and every `tool_call` checked, nested ones too: a tool with `deferred` or `codemode` exposure stays callable from codemode scripts whatever the active set |
| Advisor | `pi.events.emit("pi-claude-code:advisor", value)`, which pi-claude-code reads per request |
| Instruction | a `role` prompt section set at each `before_agent_start`, so it holds after `/new` and `/compact` |
| Compaction | after each turn, once `ctx.getContextUsage()` reaches `compactAt`: Pi's own threshold is the window minus a reserve, the same for every session. Compacting stops the run; a run cut mid-work is resumed with a hidden message |
| Other settings | `pi.events.emit("role", { name, fields })` with the whole frontmatter, for extensions that take a setting from it (cache-warmer: `cacheWarm: off`) |
| Resume | the role is noted in the session (`role` entry), so a resumed session keeps it without the flag |

A role that can't be found fails closed: every tool call is refused.

The extension knows nothing of who starts the session; the folders are given by whoever
configures Pi. `tests/survival.mjs` runs Pi in RPC mode with a fake model and checks that the
role holds through start, `/new` and `/compact`, and that the tools it excludes are refused.
