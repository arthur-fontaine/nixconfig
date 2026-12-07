// E13 end to end: a thread's hc child is its worker in the registry, and the thread's review
// closes it (worker.reap). The worker is `sleep`, started as the thread would start one
// (hc run --bg --parent <thread>); the review stands in for the thread's own.
//   HERDR_APP_HOME=<sandbox home> node test/live/workers.ts --port 17752 [lib.ts options]
// With --by-thread, the thread itself (a scripted Pi, --pi) starts the worker and runs review
// once the file named by --go exists.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { hc, ok, options, setup, sleep } from "./lib.ts";

const o = options();
const s = await setup(o);
const byThread = o.flags.has("--by-thread");
const go = process.argv[process.argv.indexOf("--go") + 1];
try {
  const c = await s.startThread(`Workers check ${Date.now().toString(36)}`, "An automated check of the registry, not real work.");
  const t = c.thread.terminal;
  ok(`thread ${c.thread.slug} in ${t}`);

  let worker: string;
  if (byThread) {
    const seen = await s.until("the thread's worker", (x) => x.workers.length > 0, 180);
    worker = seen.workers[0].terminal;
  } else {
    worker = hc("run", "--bg", "--parent", t, "--name", `hk-worker-${Date.now().toString(36)}`, "--", "sleep", "600").address;
    ok(`started worker ${worker} with hc run --bg --parent ${t}`);
    await s.until("the worker in the registry", (x) => x.workers.some((w: any) => w.terminal === worker), 30);
  }
  const card = s.card();
  assert.equal(hc("get", worker).parent, t);
  ok(`the registry shows ${t}'s workers: ${JSON.stringify(card.workers)}; needsYou ${card.needsYou}`);

  if (byThread) {
    if (card.line) ok(`the thread's status: "${card.line}"`);
    writeFileSync(go, "go");
    await s.until("the thread's review", (x) => x.column === "review", 180);
  } else {
    await s.api("POST", `/cards/${c.id}/review`, { summary: "Checked: the worker is seen and reaped." });
  }
  ok(`card ${c.id} in Review: "${(await s.api("GET", `/cards/${c.id}`)).review}"`);
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) {
    alive = hc("ls").terminals.some((x: any) => x.address === worker);
    if (alive) await sleep(250);
  }
  assert.equal(alive, false, `worker ${worker} still alive after the review\n${s.logs()}`);
  await s.until("the workers cleared", (x) => x.workers.length === 0, 10);
  ok(`the review closed worker ${worker}: ${s.logs().split("\n").find((l) => l.includes("closed worker"))?.trim()}`);
} catch (e) {
  console.error(s.logs());
  throw e;
} finally {
  await s.teardown();
}
