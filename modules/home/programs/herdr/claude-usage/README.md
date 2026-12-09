# claude-usage

The Claude subscription's usage that Herdr's Info panel shows, kept in
`~/.local/state/herdr/claude-usage.json`: the latest utilization of the 5-hour and weekly
windows (0–1, reset in epoch seconds). Nothing here runs inside Pi, and Pi writes nothing.

The `herdr-claude-usage` launchd agent (`../default.nix`) runs `idle.ts` every minute. Its tick:

1. `diagnostics.ts` reads the latest `claude-code.rate-limit` diagnostic back from the session
   files (the assistant message's `diagnostics`, in the tail of the 5 sessions modified in the
   last 15 minutes) and `idle.ts` takes it in when it is newer than the file, so a turn of any
   session moves the panel within a minute. **This is the only link to Pi**: the sessions are
   read from `~/.pi/agent/sessions` (`PI_CODING_AGENT_DIR` honoured).
2. `poll.ts` asks Anthropic's OAuth usage endpoint when the file is older than 10 minutes, so
   the figures move while no turn comes. Its own attempt file keeps the interval at 10 minutes
   whatever the agent's.

The endpoint's limit is per login and shared with Claude Code's own `/usage`. After a 429,
asking again during the lockout (about an hour) extends it (anthropics/claude-code#31637,
pingdotgg/t3code#40044 and #37053; observed, not documented). So
`claude-usage.poll.json` holds the last attempt: `failures` in a row, the last failure's
`reason` (`http-429`, `no-token`, `http-<status>`, `no-windows`, `error`) and, after a 429,
`until` (its `Retry-After` but never under 10 minutes, else one hour doubled per failure in a
row, up to 3 hours). Nothing asks before `until`. The 10 minutes allow a minute of slack, so a
tick 600 s after an ask that took a few seconds still asks. Other failures wait 20 minutes,
doubling up to 3 hours.

## Move from Pi's folder

The state used to live in `~/.pi/agent/claude-usage*.json`, written by Pi sessions too.
Activation (`herdrClaudeUsageState`) copies the old `claude-usage.json` and
`claude-usage.poll.json` to `~/.local/state/herdr/` only where the destination is missing.
Pi sessions started before the move keep polling with the old code and keep their 429 wait in
the old attempt file: the agent also waits for that file's `until` while it is in the future (it
never writes there; the old sessions don't see the agent's wait, and end with their restart).
The panel reads the new file, then the old one while the agent has not written yet.

## Running it

`idle.ts` logs failures only, to `~/Library/Logs/herdr-claude-usage.log`. `no-token` (keychain
unreadable, or the login expired) exits 0, other failures exit 1. `HERDR_CLAUDE_USAGE_DIR` and
`PI_CODING_AGENT_DIR` replace the two folders (tests, trials).

## Tests

```sh
node --test 'tests/*.test.ts'
```
