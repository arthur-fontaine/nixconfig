# roles

`pi --role <name>` runs a session in a role. A role is a markdown file in one of the folders
listed in the `roles.paths` setting: its frontmatter sets the model, the effort (thinking
level), the tools it may use (an allow-list, globs with `*`; or only exclusions, `[!edit, !write]`), the advisor (`off` or a model),
the context at which to compact (`compactAt: 100k`) and the commands bash may run (`bash:`); its
body is the instruction.

| What | How |
|---|---|
| Model, effort | `pi.setModel`, `pi.setThinkingLevel` at `session_start` (`/new` included), or at the first prompt if it comes first (an extension ahead of this one, hc-inbox, can send it while the `session_start` handlers before ours still run); a `--model` on the command line wins over the role's |
| Tools | `pi.setActiveTools` to the allowed ones, and every `tool_call` checked, nested ones too: a tool with `deferred` or `codemode` exposure stays callable from codemode scripts whatever the active set |
| Bash | with a `bash:` list, every command, nested ones too, is read as the shell would and refused unless each pipe stage matches a pattern (see below) |
| Advisor | `pi.events.emit("pi-claude-code:advisor", value)`, which pi-claude-code reads per request |
| Instruction | a `role` prompt section set at each `before_agent_start`, so it holds after `/new` and `/compact` |
| Compaction | after each turn, once `ctx.getContextUsage()` reaches `compactAt`: Pi's own threshold is the window minus a reserve, the same for every session. Compacting stops the run; a run cut mid-work is resumed with a hidden message |
| Other settings | `pi.events.emit("role", { name, fields })` with the whole frontmatter, for extensions that take a setting from it (cache-warmer: `cacheWarm: off`) |
| Resume | the role is noted in the session (`role` entry), so a resumed session keeps it without the flag |

A role that can't be found or read fails closed: every tool call is refused.

## Bash

```yaml
bash:
  - git [-C *] status **
  - git [-C *] log **
  - grep **
  - "!git ** --output* **"
```

A pattern is words: `*` is any one word, `**` any number of words (none too), a `*` inside a word
any characters of it, `[…]` words that may be left out. `!` excludes, as in `tools`; only
exclusions allow all but those, and no list allows any command. Use the block form: a pattern may
hold a comma.

The command is split into words as the shell would split it, with quotes and escapes. Anything that
would make the shell do more than run one program with those words is refused, whatever the list:
redirections, `;`, `&`, `&&`, `||`, `` `…` ``, `$(…)`, here-docs, subshells, an unquoted `$`, glob
or brace, a comment, a second line. Inside double quotes a plain `$NAME` passes, and matches only
a whole-word `*`. A pipe passes when every stage is allowed. What can't be read is refused, with
the list and a hint to delegate.

The extension knows nothing of who starts the session; the folders are given by whoever
configures Pi. `tests/survival.mjs` runs Pi in RPC mode with a fake model and checks that the
role holds through start, `/new` and `/compact`, that the tools it excludes are refused, and that a
bash list refuses what writes and lets the rest run, after `/compact` then `/new` too. Its fake
model and RPC driver are in `tests/rpc.mjs`, for tests of other roles. `tests/early-prompt.mjs` sends
the first message from an extension during a slow `session_start`, as hc types a worker's brief,
and checks that its turn is already in the role.
