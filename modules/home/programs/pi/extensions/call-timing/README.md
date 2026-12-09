# call-timing

Records when each top-level tool call starts running, as a `call-start` session entry
(`{ toolCallId, at }`), after the approval wait. Whoever reads the session file can show a running
call's elapsed time (Herdr's Info panel does).

```
node --test 'modules/home/programs/pi/extensions/call-timing/tests/*.test.ts'
```
