// E11 end to end: a To-do card with launch: thread starts a thread of its own. The daemon
// makes its worktree and opens a tab running `pi --name <slug> --role thread "<brief>"`.
//   HERDR_APP_HOME=<sandbox home> node test/live/thread-start.ts --port 17752 [lib.ts options]
// With --signals, the thread (a scripted Pi, --pi) must also report its status and go to Review.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { hc, ok, options, setup } from "./lib.ts";

const o = options();
const s = await setup(o);
try {
  const c = await s.startThread(`Thread start check ${Date.now().toString(36)}`, "An automated check of the registry, not real work: change no file, start no worker, ask nothing.");
  const t = c.thread;
  assert.equal(c.column, "in_progress");
  assert.equal(c.orchestrator, null);
  ok(`thread ${t.slug} in terminal ${t.terminal}, space ${t.space}`);

  assert.ok(existsSync(t.folder), t.folder);
  assert.equal(execFileSync("git", ["-C", t.folder, "branch", "--show-current"], { encoding: "utf8" }).trim(), t.slug);
  ok(`worktree ${t.folder} on branch ${t.branch}`);

  const term = hc("get", t.terminal);
  const argv: string[] = term.argv;
  // Herdr runs it through the login shell (`zsh -lic "$@"; exec …`): ours is the end of its argv.
  const at = argv.lastIndexOf("--role");
  assert.deepEqual(argv.slice(at - 2 - o.pi.length, at + 2), [...o.pi, "--name", t.slug, "--role", "thread"], JSON.stringify(argv));
  assert.deepEqual(argv.slice(at + 2, at + 4), ["--session-id", t.session], "its session id, to resume it (O15)");
  assert.equal(at + 4, argv.length - 1, "the brief is the last argument");
  const brief = argv[argv.length - 1];
  assert.match(brief, new RegExp(`^Card ${c.id} \\(high priority\\): Thread start check`));
  assert.ok(brief.includes(`${s.cli} review ${c.id}`), brief);
  assert.equal(term.cwd, t.folder);
  ok(`${t.terminal} runs ${argv.slice(at - 2 - o.pi.length, at + 2).join(" ")} "<brief: ${brief.split("\n")[0]} …>" in ${term.cwd}`);

  if (o.flags.has("--signals")) {
    const line = await s.until("the thread's status", (x) => Boolean(x.line), 180);
    ok(`the thread ran \`status\`: "${line.line}"`);
    const done = await s.until("the thread's review", (x) => x.column === "review", 180);
    ok(`the thread ran \`review\`: "${done.review}"`);
  }
} catch (e) {
  console.error(s.logs());
  throw e;
} finally {
  await s.teardown();
}
