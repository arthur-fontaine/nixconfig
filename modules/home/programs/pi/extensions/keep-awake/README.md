# keep-awake

While a run is going, Pi holds an idle-sleep assertion (`caffeinate -i -w <pi pid>`), from
`agent_start` to `agent_settled`, so its retries and their backoff count as the run. The display
still sleeps; a closed lid or a sleep asked for (Apple menu, power button) still sleeps the Mac.

Why: until Dec 2 this Mac never slept. On Dec 2 at 14:58 its Energy Saver settings changed (System
Sleep Timer 1 min, on AC too), and from then on it idle-slept a minute after the display turned
off, runs included. Asleep, the Claude Code stream dies; pi-claude-code's 180 s event timer counts
the sleep and fires on waking ("Claude Code stream timed out", the same second as each DarkWake),
and a zero-token "Incomplete Claude Code response" can end the run.

Check: `node modules/home/programs/pi/tests/keep-awake.mjs` (Pi in RPC mode against a slow fake
upstream; `pmset -g assertions` during and after the run).
