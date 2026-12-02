# early-steer

A message typed while Pi works (a steer) reaches the model before the next nested
call of a running codemode script, instead of after the whole script.

## Why

Claude Code hands a queued message to the model as soon as the tool calls of the
current response have run: after the tool results, before the next request (2.1.334's
query loop takes `getCommandsByMaxPriority("next")` there and sends each as a
`queued_command` attachment beside the results). Pi does the same with its steering
queue, after the whole tool batch. With `codemode.mode = "only"` nearly every
response is one codemode call whose script makes many calls, minutes of them, where
Claude Code would have made as many responses. So a steer waited for the whole script.

## What it does

- Once a steer waits (typed with Enter during a run, RPC `steer`, or an extension's
  `sendUserMessage(…, { deliverAs: "steer" })` such as hc-inbox and remote-control),
  every nested call a script starts is refused with "Not run: a message from the user
  arrived…". The call running at that moment finishes first, as a tool call does in
  Claude Code.
- The script's result ends with a line naming the calls that were not run (a cleanup it
  meant to do, say), so the model knows even if the script caught the refusal (checked by
  tests/steer-latency).
- A message `hc send` types into a working agent is such a steer (hc-inbox): a worker's
  running script stops at its next call for an orchestrator's message, and the other way
  round.
- Pi then hands the steer to the model with that result, before its next request.
- Follow-ups (Alt+Enter) wait for the run as before: they never cut a script.
- Top-level calls are left alone: a batch of parallel calls still finishes before the
  steer, as in Claude Code.
- It is loaded before the other extensions (default.nix), so a refused call never reaches
  auto-mode's classifier.

## Limits

- A long nested call (one `sleep 30`) still holds the steer until it ends. Claude Code
  moves a running `sleep` to the background for a person's message only behind
  server-side flags.
- A steer sent as a custom message (`pi.sendMessage(…, { deliverAs: "steer" })`) doesn't
  pass Pi's `input` event, so it doesn't cut a script: pi-subagents' notices that an agent
  finished come that way, and reach the model after the script, as before.
- A script that retries forever in a `catch` keeps getting refused, in milliseconds each:
  codemode has no default timeout, so it spins until Esc. Scripts with bounded loops end.
- It counts on `steeringMode: "all"` (default.nix): Pi takes every queued steer just before a
  turn starts, so at `turn_start` any steer still counted is taken as one an input handler kept
  (intercom's @mentions) and forgotten. One sent after, while the model is slow to answer,
  still cuts the script that answer starts.

## Tests

```sh
node --test 'modules/home/programs/pi/extensions/early-steer/tests/*.test.ts'
node modules/home/programs/pi/tests/steer-latency.mjs   # Pi in RPC mode against a fake API, ~4 min
```
