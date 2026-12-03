# keep-awake

While a run is going, Pi holds one idle-system-sleep assertion: its own `caffeinate -i -w <pi pid>`
child, started at `agent_start` and killed at `agent_end` (also at `agent_settled` for an abort,
and on session shutdown). `-w` ends it with Pi, even when Pi is killed or crashes. A retry or a
queued message starts another run, which holds again.

Only `PreventUserIdleSystemSleep`: no display-sleep or user-active assertion (not `-d`, `-u`), so
the display still sleeps and the screen still locks by its own rules. A closed lid, a low battery or
a sleep asked for still sleep the Mac; pi-claude-code's incomplete-response patch lets Pi retry what
that cuts. Caffeinates started by anyone else (Arthur's, Smallcast's) are never looked at: the
extension only kills the child it spawned. Several Pi sessions each hold their own.

Why: until Dec 2 this Mac never slept. On Dec 2 at 14:58 its Energy Saver settings changed (System
Sleep Timer 1 min, on AC too), and from then on it idle-slept a minute after the display turned
off, runs included. Asleep, the Claude Code stream dies; pi-claude-code's 180 s event timer counts
the sleep and fires on waking ("Claude Code stream timed out", the same second as each DarkWake),
and a zero-token "Incomplete Claude Code response" could end the run.

Check: `node modules/home/programs/pi/tests/keep-awake.mjs`: Pi in RPC mode against a slow fake
upstream; `pmset -g assertions` during and after a run that settles, is aborted, or is killed, with
another caffeinate running all along, and two Pi at once.
