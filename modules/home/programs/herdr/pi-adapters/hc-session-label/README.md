# hc-session-label

Pi extension Herdr adds (`nixconfig.pi.extensions`). In a terminal Herdr runs (`HC_TERMINAL_ID`):

- labels it `pi.session=<session file>` through `hc label` (cleared on shutdown): the Info panel and
  `scripts/token-report.mjs` find the session by it;
- notes the hc parent in a `hc-terminal` entry of the session (terminal, parent, the parent's session
  file), which token-report groups a worker's spend under its thread by.

```
node --test 'modules/home/programs/herdr/pi-adapters/*/tests/*.test.ts'
```
