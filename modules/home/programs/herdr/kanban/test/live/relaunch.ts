// O15 end to end: a card that starts again never gets a second `pi --name <slug>`. Back from
// Review while its thread still runs, the registry shows that thread (agent.focus); back from
// Backlog after it exited, the registry resumes its session (--session-id) in a new tab of its
// space and closes the shell the old tab kept.
//   HERDR_APP_HOME=<sandbox home> node test/live/relaunch.ts --port 17752 [lib.ts options]
// The thread (--pi) must keep running until the file named by --exit-file exists, and then
// exit on its own, as Pi does on /quit; without --exit-file it gets ctrl+c, which may end the
// tab's shell too (then the resumed thread gets a space of its own).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { hc, ok, options, setup, sleep } from "./lib.ts";
import { programRuns } from "../../src/thread.ts";

const o = options();
const exitFile = process.argv.includes("--exit-file") ? process.argv[process.argv.indexOf("--exit-file") + 1] : null;
const s = await setup(o);
const runs = (t: string) => { try { return programRuns(hc("get", t)); } catch { return false; } };
// Its program, past the tab's shell: a thread works a while before its review.
const started = (t: string) => { try { const g = hc("get", t); return g.state === "live" && g.foreground?.pid && g.foreground.pid !== g.pid; } catch { return false; } };
try {
  const c = await s.startThread(`Relaunch check ${Date.now().toString(36)}`, "An automated check of the registry, not real work.");
  const first = c.thread;
  assert.match(String(first.session), /^[0-9a-f-]{36}$/, "no session id recorded");
  ok(`thread ${first.slug} in ${first.terminal}, session ${first.session}`);
  assert.ok(hc("get", first.terminal).argv.join(" ").includes(`--session-id ${first.session}`));
  for (let i = 0; i < 120 && !started(first.terminal); i++) await sleep(250);
  assert.ok(started(first.terminal), `${first.terminal}'s program never started`);

  await s.api("POST", `/cards/${c.id}/review`, { summary: "Checked: back to Review." });
  await s.api("POST", `/cards/${c.id}/move`, { column: "in_progress" });
  await s.until("the relaunch", (x) => x.column === "in_progress" && s.logs().includes("focused"), 30);
  const shown = s.card();
  assert.deepEqual(shown.thread, first, "a running thread changed terminal");
  assert.ok(runs(first.terminal), "the thread stopped running");
  ok(`back from Review while it runs: ${s.logs().split("\n").find((l) => l.includes("focused"))?.trim()}`);

  if (exitFile) writeFileSync(exitFile, "exit");
  else hc("keys", first.terminal, "ctrl+c");
  for (let i = 0; i < 40 && runs(first.terminal); i++) await sleep(250);
  assert.ok(!runs(first.terminal), `${first.terminal}'s program still runs after ctrl+c`);
  ok(`${first.terminal}'s thread exited; hc keeps its tab's shell: ${hc("get", first.terminal).foreground?.name}`);

  await s.api("POST", `/cards/${c.id}/move`, { column: "backlog" });
  await s.api("POST", `/cards/${c.id}/move`, { column: "todo" });
  const back = await s.until("the resumed thread", (x) => x.column === "in_progress" && x.thread?.terminal && x.thread.terminal !== first.terminal, 60);
  const argv = hc("get", back.thread.terminal).argv.join(" ");
  assert.ok(argv.includes(`--session-id ${first.session}`), argv);
  assert.ok(argv.includes(`--name ${first.slug}`) && argv.includes("back in progress"), argv);
  if (exitFile) {
    assert.equal(back.thread.space, first.space, "not resumed in its own space");
    assert.deepEqual({ ...back.thread, terminal: first.terminal }, first);
    ok(`resumed as a new tab of its space ${first.space}`);
  }
  ok(`back from Backlog after it exited: ${s.logs().split("\n").find((l) => l.includes(" resumed "))?.trim()}`);
  ok(`${back.thread.terminal} runs ${argv.slice(argv.indexOf("--name")).slice(0, 160)}…`);
  let old = true;
  for (let i = 0; i < 20 && old; i++) { old = hc("ls").terminals.some((x: any) => x.address === first.terminal); if (old) await sleep(250); }
  assert.ok(!old, `the old tab's shell ${first.terminal} is still there`);
  ok(`the old tab's shell ${first.terminal} is closed; one pi --name ${first.slug} only`);
} catch (e) {
  console.error(s.logs());
  throw e;
} finally {
  await s.teardown();
}
