# The pi-claude-code package Pi loads (default.nix's settings.packages), in its own file so
# tests/advisor-live-row can build exactly this derivation, patches applied, without a rebuild.
{ pkgs }:
# earendil-works/pi-claude-code with patches/pi-claude-code-caller-cache.patch: a caller's own
# prompt-cache breakpoints on user blocks reach the API (auto-mode places them where Claude
# Code's classifier does), and a model asked for by full id ("claude-sonnet-5") isn't routed
# through Claude Code's "sonnet" alias, which now means Sonnet 5.5; a spawn that lands while
# Claude Code's updater rewrites its binary (ENOEXEC) is tried again; a rewritten request keeps
# at most the API's four cache breakpoints. With patches/pi-claude-code-status-cache.patch,
# Pi's startup no longer waits for six `claude auth status` (seconds each): they share
# one, and the last logged-in answer is kept in ~/.pi/agent/cache. With
# patches/pi-claude-code-keep-thinking.patch, the signed thinking of earlier turns reaches
# the API again: Claude Code dropped it from every replayed turn, so the model re-planned
# from scratch at each tool round (the looping chats). With
# patches/pi-claude-code-thinking-summary.patch, the thinking comes summarized (the API's
# default is now omitted, an empty text) for thinking-rows to show. With
# patches/pi-claude-code-raw-tool-results.patch, tool results go out as Pi has them: Claude Code
# trimmed the newest one and the next request replayed it untrimmed, which voided the prompt
# cache from it on (from the system prompt on, past the API's 20-block lookback). With
# patches/pi-claude-code-advisor.patch, the advisorModel setting reaches Claude Code, which
# attaches Anthropic's server-side advisor tool to the main request, as it does for itself,
# rather than Pi calling Fable on its own: the advisor's reads then count as Claude Code's do,
# toward the plan's weekly limit, while Fable's own weekly limit and usage credits stayed at 0
# (tests/advisor-check, tests/claude-usage). Pi's tools no longer replace Claude Code's
# advisor tool, and the advisor's blocks are replayed on later turns. Its transcript row is drawn
# in the tool rows' column and opens like one (click, Ctrl+O) on the advice, or says it's
# encrypted (Fable's is). With
# patches/pi-claude-code-relay-failure.patch, a 200 stream that breaks mid-answer says who broke
# it (the upstream's reset, or Claude Code hanging up) where it only said "relay failure Error",
# and reads "stream was interrupted", which Pi's retry pattern knows: Pi retries the turn rather
# than ending it. A cut turn returns no message, so its half-sent tool call never runs; a
# 4xx, refusal or usage limit stays as retryable as it was. A relay whose Claude Code hung up
# mid-stream stops there rather than waiting forever for it to drain. With
# patches/pi-claude-code-advisor-scope.patch, the advisor goes only where Claude Code puts it:
# on an agent loop's turns (the session's own, a subagent's), not on side requests (auto-mode's
# classifier, titles, summaries), which all carried it and could each call Fable. An Advisor
# row is added only for a call made by that session's turn, once per call. No runtime dependencies:
# its imports are Pi's own packages.
# patches/pi-claude-code-advisor-context.patch: a turn with an advisor call makes two requests and
# Claude Code sums them, so Pi saw the conversation twice and compacted at half its window. The
# turn's totalTokens (what Pi compacts on) is now its last request; the billed components stay summed.
# patches/pi-claude-code-advisor-cache.patch: the advisor tool gets its own prompt cache
# (caching 1h, set on every request), which Claude Code doesn't send: each advisor call
# re-read the whole transcript at Fable's full input price. Replayed on Pi's real advisor calls
# since 16/11: about −15 % of the advisor's spend.
# patches/pi-claude-code-advisor-live-row.patch: the Advisor row is drawn as soon as the advisor
# starts reading (its server_tool_use streams seconds to minutes before its result, with nothing
# else on screen meanwhile), running with compact-tools' dot and the time so far, and turns into
# the finished row in place; a call cut off reads "interrupted" once its turn ends
# (tests/advisor-live-row replays a recorded Fable stream through it).
# patches/pi-claude-code-incomplete-response.patch: a turn where Claude Code never reached the API
# (no request through the relay, so no message_stop) says what Claude Code said, in an error message
# or one of its own, so Pi's retry pattern decides (a connection error is retried, a login or billing
# one isn't), or, with nothing said, "stream ended before message_stop", which Pi retries. It read
# "assistant, message_stop and one result required", which Pi doesn't retry, so the run ended (Nov 3,
# Nov 11, Dec 1, and Dec 3 at 00:04 during dark wakes; what Claude Code said then wasn't kept).
# patches/pi-claude-code-advisor-session.patch: the advisor is set per session. Another extension
# (roles) emits "pi-claude-code:advisor" on pi.events with a model or "off", PI_ADVISOR sets it for
# the process, and both win over the advisorModel setting; read at each request. Off, Claude Code
# sends neither the advisor tool nor its "# Advisor Tool" prompt (tests/advisor-request.mjs).
# patches/pi-claude-code-advisor-replay.patch: later turns replay the first turn's leading system
# message, which adds Claude Code's advisor tool when it was on. Replayed once the advisor went off
# (an hc worker's first turn ran before its role turned it off), it referenced a tool the request
# no longer had, and every turn after the first failed with a 400 ("tool_addition/tool_removal
# references unknown tool 'advisor'"). When it adds a tool the request doesn't declare, Claude
# Code's own leading message goes out instead (tests/advisor-replay.mjs: advisor on then off, off
# then on, on then on, the last replayed as first sent).
pkgs.runCommand "pi-claude-code-70abb65-patched" { } ''
  cp -r ${
    pkgs.fetchFromGitHub {
      owner = "earendil-works";
      repo = "pi-claude-code";
      rev = "70abb65186592ca788b29b3db22c3160d629c41f";
      hash = "sha256-9BHTz/IRf8jZczVYoXtypepBDmWJ9+5id6hwZUdeSV0=";
    }
  } $out
  chmod -R u+w $out
  patch -d $out -p1 < ${./patches/pi-claude-code-caller-cache.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-status-cache.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-keep-thinking.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-thinking-summary.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-raw-tool-results.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-advisor.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-relay-failure.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-advisor-scope.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-advisor-context.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-advisor-cache.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-advisor-live-row.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-incomplete-response.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-advisor-session.patch}
  patch -d $out -p1 < ${./patches/pi-claude-code-advisor-replay.patch}
''
