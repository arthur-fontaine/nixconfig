# Background tools for Pi

`bash` takes `background: true`. The command then runs in an hc terminal, a child
of the one Pi runs in. Herdr shows it under the thread like a worker, with its state,
a peek at its output and a Stop button. When it exits, hc types a note into Pi with
its exit code and last lines, and hc-inbox turns that note into a message that wakes
the model.

```
tools.bash({ command: "pnpm dev", background: true })
→ Started in the background as hc terminal t1xy (pnpm-dev-jfffn), a child of this session in Herdr. …
```

Then use plain hc: `hc read <t>` for its output, `hc wait <t> --output <text>` to wait for a line,
`hc kill <t>` to stop it, and `hc rm <t>` once you're done with it.

## How

- This extension overrides `bash` (`registerTool` with the same name) with the built-in
  definition, rebuilt with the same `shellCommandPrefix` and `shellPath` settings, plus
  `background` in its schema. Without the flag, the call is the built-in's own.
- With the flag, the call runs `hc run --bg --json --name <words>-<call id tail> --cwd <cwd> --
  /usr/bin/env PI_SHELL_ENV=background $SHELL -lic '<direnv export>; exec "$2" -c "$1"'
  pi-background <command> <shellPath or /bin/bash>`. hc's core starts terminals with the login
  session's environment, not Pi's, so the person's interactive login shell and direnv rebuild
  it, as shell-env does for Pi. The command then runs in the same shell as Pi's foreground
  bash (no zsh aliases). The exit code is the command's own.
- The call's result is bash's: its text for the model, and `structuredContent` in bash's
  declared shape for codemode scripts (`output` holds the text, `exit_code` is the launch's).
- `PI_SHELL_ENV=background` in argv is how my-threads tells a background command from a
  worker: it draws a terminal mark, `working` while it runs (plain programs report no
  status), and a Stop button (`terminal.kill`).
- Outside hc (`HC_TERMINAL_ID` unset) or outside the TUI (no hc-inbox to take the note),
  `background: true` fails with a message saying so, rather than running a server in the
  foreground forever.
- `timeout` doesn't apply to a background command. Stop it with `hc kill`.
- A thread's registry counts these terminals as its children, so `herdr-threads review`
  refuses while one is still alive.

This replaces the earlier detach machinery (Ctrl+B, `bash_output`, `bash_kill`, the
detached row and the footer count), which is gone. A command that is already running in
the foreground can't be moved into an hc terminal.

## Tests

```sh
node --test 'modules/home/programs/pi/extensions/background-tools/tests/*.test.ts'
```
