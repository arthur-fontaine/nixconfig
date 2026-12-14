# herdr-threads

The thread registry: cards that start as Pi threads in Herdr, each in a worktree of its
project. The `my-card` mod is its UI; this folder is the daemon behind it and the
`herdr-threads` CLI. It was called herdr-kanban: that name stays as a second command
for the same binary (`herdr-kanban status k3 …` still works, with no end date), because
threads started before the rename have it in their brief.

In Herdr, the left sidebar (my-threads) lists the cards by status, joined to their thread's
row. Hover a row for its gestures (Start, Stop, To backlog, To Up next, Send back, Done,
Reopen); click it to open the card's dialog; + beside the filter captures a new card in Up
next.

A card can carry files of any kind: in its dialog, paste a screenshot (⌘V in the prompt),
drop files from Finder, or use Attach files. Images show as thumbnails, other files as
chips; × removes one. The thread gets their paths with the card.

Backlog → **To-do** → **In progress** → **Review** → Done

- **To-do** cards start by themselves, most urgent (then oldest) first, as soon as
  all their requirements are met (below). Backlog cards never start by themselves.
- **In progress**: the card runs as a thread of its own (below).
- **Review**: only the thread puts a card there, by running
  `herdr-threads review <id> "<summary>"` when the work is done (its brief says so).

## Threads (E11; every card since E19)

A card starts as a **thread** of its own (threads/model.json, `thread.start` and
`thread.activate`): `launch: "thread"`, the default, and the only value the API takes (MCP
and the CLI don't ask).

**Old cards (E25).** No card is sent to a project orchestrator any more: every card loads as
`launch: "thread"`. The `orchestrator` ref an old card carries stays on it and is only read:
a card in Review or Done shows it, and sent back it starts as a thread and its ref is cleared
then. A card an orchestrator had In progress isn't started again; it leaves In progress by its
review, a stop or Done.

**An old orchestrator's card sent back (A24).** When a card an orchestrator reviewed (an
old `orchestrator` ref, no thread, a review) starts again, `prior.ts` looks for the work it left,
read-only: the branch or worktree its review names, then the branches the orchestrator's (or a
worker's) Pi session made for the card, checked against git (`git --no-optional-locks`, no
fetch); names like the card's and the default branch's commits of its time are only leads.
- **Found and not merged**: the thread's worktree starts from that branch, on its own `<slug>`
  branch, and its brief says to continue it (and where the old worktree is, if it still is).
- **Already merged**: the brief says the work is in `origin/<default>`, which every thread's
  base contains anyway (A26), or in the local default branch when origin lacks it; then the worktree starts there.
- **Not proven**: no base; the brief says a previous work may exist and lists the leads, to look
  before redoing anything.

The brief quotes the previous review either way. `review` stays on the card until a thread
starts (a failed start keeps it), and `reviewed: {at, startedAt}` keeps the window of the run
it reports (a card loaded in Review gets its `movedAt` and `startedAt`). The daemon's log
gives what was found and why.

- **Its slug** names its folder, its Pi session and its tab: the title as
  `conventions/thread.js` cuts it (32 characters at most), with `-<card id>` when another
  card's thread has it.
- **Its folder**: in a project, a worktree on branch `<slug>` where the repo's worktrees
  already are (beside a bare clone, or where most of its others live), else under
  `~/.herdr/worktrees/<project>`. Without a project: `~/.herdr/threads/<slug>`. One that is
  there already is reused, so a start that failed can run again.
- **Its base (A26)**: an old orchestrator's branch when A24 found one; else, after `git fetch
  origin` (20 s at most, its process group killed past that; a failure stops nothing), the more
  advanced of the local default branch and `origin/HEAD`: the local one when it contains
  origin's (unpushed work isn't left out), origin's when the local one is behind or equal, and
  origin's when they have diverged, which the brief tells the thread. Without a remote, the local
  one. The daemon's log gives the base and why.
- **Its tab**: `herdr-app do space.new` (in the background) running
  `pi --name <slug> --role thread --session-id <uuid> --approve "<brief>"` (`--approve`: the
  worktree's project files are trusted, as a worker's are), the brief being the card and
  the registry commands it reports with. Without a Herdr window, `hc run` with Herdr's labels.
- **The card** keeps `thread: {slug, folder, branch, terminal, space, session}`; `orchestrator`
  stays null (an old card's is cleared when its thread starts).
- **Starting again** (O15), back from Review or Backlog: never a second `pi --name <slug>`. If its
  Pi still runs (`hc get`: the terminal's foreground is another process than the shell a Herdr
  tab keeps after its program exits), `herdr-app do agent.focus` shows it. Otherwise the same
  argv with the same `--session-id` resumes its session (Pi opens the folder's session of that
  id), in a new tab of its space, with a short "back in progress" message; the old tab's shell
  is closed. When hc can't tell, nothing opens and the card waits in To-do with why.
- **Its signals** (E12), by the CLI, which the brief gives in full (`--url` included), never by
  `hc send`: nothing wakes a model.
  - `status <id> "<one sentence>"`: the card's `line`, what its row shows.
  - `claim <id> <resource>`: the card's `claims`. Refused (409) while another card in
    progress holds it, by a claim or by its `factors.exclusive`; the `exclusive` requirement
    counts claims too. `release <id> [resource]` gives one back, or all. Review, Backlog and Done give
    them all back.
  - `review <id> "<summary>"`, as before: the only way to Review. Refused (409) while hc shows
    the thread live workers (O14): their exit notes would wake it right after its review. The
    thread stops them first; when hc can't be read, the review goes through.
- **Its workers** (E13): at every pass, the registry reads `hc ls --json`. The terminals whose
  `parent` is the thread's are its `workers` (`{terminal, name, status}`), and a thread that is
  `blocked` in hc `needsYou` (the registry's own rule until `conventions/status.js`, E27).
  When the thread leaves In progress (review, Backlog, Done, deleted), the registry reads hc
  again and closes its live workers with `hc kill` (`worker.reap`), a safety net behind O14. Only the children of a
  thread card's own terminal: an old orchestrator's card, or a thread card without a terminal,
  closes nothing. A thread needs no project. A start that fails goes back to To-do with its error.

`threads/src` imports `../../conventions/*.js`: nix builds the daemon from `threads/` and
`conventions/` together and installs `conventions/` beside `lib/herdr-threads`, so the
path is the same in the repo and in the store.

## Running

launchd runs `herdr-threads daemon` (agent `org.nix-community.home.herdr-threads`, formerly `herdr-kanban`,
declared in `../default.nix`). Logs: `~/Library/Logs/herdr-threads.log`. State:
`~/.local/share/herdr-kanban/state.json` (cards, settings, known projects, paired
clients' token hashes), written atomically (temp file + rename). The folder keeps its
old name on purpose: moving it while the daemon runs at a rebuild is a risk for no gain.

Every variable below is also read as `HERDR_KANBAN_<name>` (the old name) when
`HERDR_THREADS_<name>` isn't set.

| Variable | Default | |
|---|---|---|
| `HERDR_THREADS_STATE_DIR` | `~/.local/share/herdr-kanban` | |
| `HERDR_THREADS_PORT` | `7742` | local API, 127.0.0.1 only (the process-bridge has 7741 and 7743) |
| `HERDR_THREADS_MCP_PORT` | `7744` | MCP, all interfaces, only while enabled |
| `HERDR_THREADS_NAME` | `Herdr Kanban` | the Bonjour instance name |
| `HERDR_THREADS_CLI` | `herdr-threads` | how a thread's brief says to call `review` |
| `HERDR_THREADS_TICK_MS` | `15000` | scheduler pass interval (it also runs on every change) |
| `HERDR_THREADS_PI` | `["pi"]` | a test's stand-in for `pi` in the threads it starts (JSON argv) |
| `HERDR_THREADS_JUDGE_PI` | `["pi"]` | the same for the judge's `pi --print` |
| `HERDR_THREADS_DISCOVER` | `1`, `0` with `HERDR_THREADS_STATE_DIR` | `1`: Herdr's spaces and project spaces add projects. `0`: only `add-project`'s and those in the state, for a test's daemon (never the person's repos) |

Why TypeScript without a build: Node 24 strips types itself, so `src/*.ts` run as they
are (erasable syntax only, see `tsconfig.json`). Nix fetches the pnpm dependencies
(`fetchPnpmDeps`, hash in `../default.nix`: update it when `pnpm-lock.yaml` changes)
and runs the unit tests while building.

## Scheduler

Every 15 s and after every change, each To-do card (by priority, then age) gets its
**requirements** (model.json, `requirement`): `CHECKS` in `src/scheduler.ts` for the mechanical
ones, and the judge's answers for the ones in words. A card starts when all are met
(`thread.activate`); the others are on the card, `requirements` (`{kind, what, state, reason,
at}`) and `waiting` (their reasons, which the UI shows). A check is `{ kind, check(card, ctx,
running) → [{what, unmet: null | reason}] }`; add one to the list.

**There is no limit on how many cards run** (A10): `maxInProgress` and its slots are gone, and so
is setting it to 0 as a global pause (Backlog is the pause). Free RAM and exclusive resources are
the guards: cards started in a pass count against the RAM and resources of the rest of it.
**The Backlog never starts on its own**; only To-do cards are checked.

- **ram**: free RAM (`vm_stat`: free + inactive + speculative + purgeable) minus what cards
  started this pass need ≥ `minFreeRamGB` (default 4) + the card's `ramGB`. Unreadable RAM
  never blocks.
- **exclusive**: no running card holds a resource it needs (`ios-simulator`,
  `android-emulator`, `heavy-build`, `browser`, `docker`), by its own needs or a claim.
- **after**: each card in `factors.after` is Done ("after @thread", by card id). An unknown id
  holds the card back, saying so.
- **judged**: each condition in `factors.when`, `unchecked` until the judge answers (below).
- **retry** (daemon side): a failed start waits 2 minutes.

**The judge** (E15, `src/judge.ts`, model.json `judge`, O6) is the registry's only model call
(R11, checked by check-deps). One decision per call: `pi --print --role dispatcher --name
judge-<card> --model claude-sonnet-5-5 --thinking low --no-tools --no-skills --no-context-files
--no-prompt-templates --no-mcp -- "<prompt>"`, run in `<state dir>/judge`. The prompt (6,000
characters at most) holds the condition, the card, and the facts the registry has (the time,
what's in progress, free RAM, the card's other requirements); the answer must hold
`{"met": boolean, "reason": "…"}`. Anything else (no JSON, an error, 2 minutes without an
answer) is `unmet` with why. A condition is asked when its card enters To-do, then again every
30 minutes while unmet; every outcome is stamped (`at`), so a failing judge isn't called at every
pass. One call at a time. The answer shows on the card (`waiting`: `<condition>: <reason>`), and
a card that left To-do meanwhile drops it. `token-report.mjs --kind judge` counts the judge-*
sessions apart.

Moving a card to another column clears its requirements: back in To-do, every condition is
asked again. Dragging a card to In progress by hand starts it at once, whatever its
requirements say.

**What a card needs** is set by hand, and by nothing else: no model predicts it, and
tokens aren't counted at all. Creating the card (`POST`, `create_card`, `herdr-threads add`)
or the card dialog (or `PATCH`, `update_card`, `herdr-threads set`) sets `factors.ramGB` (0-512), `factors.exclusive` (lowercase slugs, deduplicated; any
name works, the dialog offers the ones above), `factors.after` (card ids) and `factors.when` (5
sentences at most). The dialog doesn't edit `after` and `when` yet. The scheduler uses them at
its next pass, which the edit triggers. A To-do card may start at that very pass, so give its factors when creating it: once it is In
progress, a non-empty `after` or `when` is refused (409: it would hold nothing back), while
`exclusive` (a running card holds it) and `ramGB` still change. A state file from when Sonnet estimated cards and a
token budget capped them, or with `maxInProgress`, reads without those fields.

## Local API

`http://127.0.0.1:7742/api`, JSON. No auth (loopback only), but a `Host` other than
loopback is refused (403, against DNS rebinding) and every `POST`/`PATCH` needs
`Content-Type: application/json` (415 otherwise: a web page can't send that
cross-origin without a preflight, which is never answered).

| Route | |
|---|---|
| `GET /api/state?since=<version>&wait=<ms>` | everything the UI shows: `{version, cards, settings, projects, freeRamGB, pairing: {pending, clients}, mcp: {enabled, listening, port, error}}`. With `since`, waits (25 s, at most 60) for a newer version: a long poll. |
| `GET /api/cards` | all cards |
| `POST /api/cards` | `{title, prompt?, project?, priority? (0-3), column?, launch? (thread), attachments?, factors?: {ramGB?, exclusive?, after?, when?}}` → the card (201) |
| `GET /api/cards/:id` | one card |
| `PATCH /api/cards/:id` | `{title?, prompt?, project?, priority?, column?, launch?, attachments?, factors?: {ramGB?, exclusive?, after?, when?}}` |
| `DELETE /api/cards/:id` | the card and its attached files |
| `POST /api/attachments` | `{path, name?}`: copies that local file (absolute path, 512 MB at most) into the staging area → `{id, name, size, mime, path}` (201) |
| `DELETE /api/attachments/:id` | throws a staged file away |
| `POST /api/cards/:id/move` | `{column}`: `backlog`, `todo`, `in_progress` (starts it now), `done`. Not `review`. |
| `POST /api/cards/:id/review` | `{summary}`: the thread's report, the only way to Review |
| `POST /api/cards/:id/status` | `{line}`: what its thread is doing, one sentence (300 characters at most) |
| `POST /api/cards/:id/claim` | `{resource}`: a running card takes an exclusive resource; 409 while another holds it |
| `POST /api/cards/:id/release` | `{resource?}`: gives it back, or all of them |
| `GET /api/settings`, `PATCH /api/settings` | `{minFreeRamGB, mcpEnabled}`; `mcpEnabled` opens or closes the MCP port |
| `GET /api/projects` | `[{key, name, root}]`, from Herdr's spaces (`herdr-app ls`) and repos added by hand |
| `POST /api/projects` | `{folder}`: add the repo that folder is in |
| `POST /api/projects/refresh` | look at Herdr's spaces again now |
| `GET /api/pairing` | `{pending: [{code, client, expiresAt}], clients: [{id, name, createdAt, lastUsedAt}]}` |
| `DELETE /api/clients/:id` | revoke a paired client |

Errors are `{error}` with 400 (bad input), 404, 413, 415, 429 (pairing rate limit) or 500.

A card: `{id ("k12"), title, prompt, project (key), priority (0 low … 3 urgent),
factors ({ramGB, exclusive, after, when, notes} | null), requirements ([{kind, what, state, reason, at}]),
column, launch (thread), createdAt, updatedAt, movedAt, startedAt,
orchestrator ({terminal, name, space} | null), thread ({slug, folder, branch, terminal,
space, session} | null), line (its thread's status | null), claims (resources), workers
([{terminal, name, status}]), needsYou, review (summary | null), reviewed ({at, startedAt} | null), waiting (reasons), error, attachments
([{id, name, size, mime, path}])}`. Times are ms since the epoch. A project key is my-threads's repo key: `JSON [null, <git common dir>]`.

**Attachments**: files are the daemon's own copies. The card dialog stages each file it
gets (pasted, dropped, picked) with `POST /api/attachments`, then saves the card with
`attachments`: the card's whole list of ids, those it keeps and staged ones. Staged files
move to `<state dir>/attachments/<card id>/<name>` (`name (2).ext` on a clash), files
left out of the list are deleted, and so is the folder with its card. A thread's brief
lists their absolute paths. Staged files a day old, and folders of
cards that are gone, are swept when the daemon starts.

## MCP (remote agents)

Off by default; switched on from the kanban's settings in Herdr. Then the daemon
listens on `0.0.0.0:7744` and announces `_herdr-kanban._tcp` with Bonjour
(`dns-sd -R "Herdr Threads" _herdr-kanban._tcp local 7744 path=/mcp`). Find it with
`dns-sd -B _herdr-kanban._tcp`, then `dns-sd -L "Herdr Threads" _herdr-kanban._tcp`.

Endpoint: `POST http://<mac>:7744/mcp`, Streamable HTTP, stateless, JSON responses.

Pairing, like a Chromecast:
1. `pair_start {client_name}` (no token needed). Herdr shows a 6-digit code (in the
   kanban, plus a toast). Codes last 2 minutes; 3 requests a minute at most.
2. `pair_confirm {code}` → `{token}`. 5 wrong codes in a minute lock confirmation
   for that minute and drop pending codes.
3. Every later request sends `Authorization: Bearer <token>`. Tokens are stored as
   sha256 hashes, listed and revocable in the kanban's settings. A revoked or unknown
   token gets HTTP 401; no token gets a tool error on everything but pairing.

Tools: `pair_start`, `pair_confirm`, `list_projects`, `list_cards {column?, project?}`,
`get_card {id}`, `create_card {title, prompt?, project?, priority?, column?: backlog|todo, factors?}`,
`update_card {id, title?, prompt?, project?, priority?, factors?: {ramGB?, exclusive?, after?, when?}}`, `move_card {id, column}` (not to Review).

## CLI

```
herdr-threads review <id> <summary>
herdr-threads status <id> <sentence>
herdr-threads claim <id> <resource>
herdr-threads release <id> [resource]
herdr-threads ls [column] [--json]
herdr-threads show <id>
herdr-threads add <title> [--prompt <text>] [--project <name|key>] [--priority 0-3] [--todo] [--thread] [--ram <GB>] [--exclusive a,b] [--after k3,k4] [--when "<condition>"]…
herdr-threads move <id> <column>
herdr-threads set <id> [--ram <GB>] [--exclusive ios-simulator,heavy-build | --exclusive none] [--after k3,k4 | none] [--when "<condition>"]… [--when none]
herdr-threads projects
herdr-threads add-project <folder>
herdr-threads daemon
```

`--url` or `HERDR_THREADS_URL` points it at another daemon (`HERDR_THREADS_PORT` too).

A multi-line `--prompt` (or `propose --brief`) takes real line breaks inside its quotes. A
shell's `"…"` keeps `\n` as two characters, and so does the card: quoting a text with
`JSON.stringify` for a shell gives exactly that. The CLI doesn't unescape it (a brief may mean
the two characters); it warns on stderr when a text has `\n` and no line break.

## Tests

```sh
pnpm test                          # unit: scheduler, pairing, store, adapters, threads (also run by nix)
node test/live/mcp-check.ts        # a real daemon on 17742/17743: Bonjour, pairing, auth, MCP on/off
node test/live/thread-start.ts --port 17752   # E11: a thread card gets its worktree and pi --role thread
node test/live/workers.ts --port 17752        # E13, O14: a thread's hc child is its worker; review refused while it lives, reaped at a stop
```

The thread checks start their own daemon (`--bin` for an installed one; from `src/` it needs
`pnpm install` first) and close what they made. Point them at a sandbox window with
`HERDR_APP_HOME=<sandbox home>` (`scripts/sandbox up`), not the person's own; `--project` takes
a repo (the sandbox's fixture), else they make a scratch one. A thread runs `sleep` instead of
Pi unless `--pi '<json argv>'` says otherwise (`--signals` / `--by-thread` then wait for a
scripted thread's own `status`, worker and `review`).
