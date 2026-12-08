# @ mentions for Pi

Typing `@` completes the names of recent Pi sessions, next to Pi's file
completions. The chosen `@name` stays in the text and goes to this session's
agent as a reference. Nothing is sent to another session: hc is the only
messenger between agents.

- Sessions are the Pi sessions of the last 24 hours (names read from
  `~/.pi/agent/sessions`, the last 40 files), except the current one. They are
  not known to be alive, and no hc terminal is attached to the name.
  Both wait for the hc session-directory adapter (E34).
- The session-name extension names sessions, so the names follow the task.
- A name that isn't a session is left to Pi's file completion.
