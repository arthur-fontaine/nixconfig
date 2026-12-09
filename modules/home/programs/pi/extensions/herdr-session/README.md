# herdr-session

What Herdr's Info panel reads from Pi: the session file of each terminal (an `hc label`),
and the Claude subscription's usage in `~/.pi/agent/claude-usage.json`.

## Usage

`claude-usage.json` holds the latest utilization of the 5-hour and weekly windows (0–1,
reset in epoch seconds). Three writers:

- each response through the `claude-code` provider (its rate-limit headers), written by the
  session at `message_end`, the main source,
- `idle.ts`, run every minute by the `pi-claude-usage` launchd agent (`../../default.nix`),
  which first reads the latest `claude-code.rate-limit` diagnostic back from the session
  files (`diagnostics.ts`: the assistant message's `diagnostics`, in the tail of the
  5 sessions modified in the last 15 minutes) and takes it in when it is newer than the file;
  so a turn of any session moves the panel within a minute, and
- `poll.ts`, which asks Anthropic's OAuth usage endpoint when the file is older than 10
  minutes, one process at a time: the Pi sessions, and then the same `idle.ts` tick, so the
  figures move while no Pi runs. Its own attempt file keeps the interval at 10 minutes
  whatever the agent's.

The endpoint's limit is per login and shared with Claude Code's own `/usage`. After a 429,
asking again during the lockout (about an hour) extends it (anthropics/claude-code#31637,
pingdotgg/t3code#40044 and #37053; observed, not documented). So
`claude-usage.poll.json` holds the last attempt for every process: `failures` in a row, the
last failure's `reason` (`http-429`, `no-token`, `http-<status>`, `no-windows`, `error`)
and, after a 429, `until` (its `Retry-After` but never under 10 minutes, else one hour
doubled per failure in a row, up to 3 hours). No process asks before `until`. The 10
minutes allow a minute of slack, so a tick 600 s after an ask that took a few
seconds still asks. Other failures wait 20 minutes, doubling up
to 3 hours.

`idle.ts` (`node idle.ts`, `PI_CODING_AGENT_DIR` honoured) logs failures only, to
`~/Library/Logs/pi-claude-usage.log`. `no-token` (keychain unreadable, or the login
expired) exits 0, other failures exit 1.

## Tests

```sh
node --test 'tests/*.test.ts'
```
