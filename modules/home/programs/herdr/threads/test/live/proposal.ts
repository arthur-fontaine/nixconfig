// E16 and E17 end to end: a thread card's thread proposes two threads with the registry's CLI;
// the judge (`pi --print`, or HERDR_THREADS_JUDGE_PI's stand-in) decides each on a pass: one
// accepted (an Up next card naming @<thread>), one dismissed with its reason; then the person
// reverses both with `herdr-threads proposal`. Both are proposed `--after` their parent, so the
// accepted card waits in To-do rather than starting a thread.
// E16's check runs it --by-thread: the thread (a scripted Pi, --pi) runs the two propose commands
// itself (titles "Accept …" and "Dismiss …", --after its card), and HERDR_THREADS_JUDGE_PI is the
// branch's Pi on a fake provider:
//   HERDR_APP_HOME=<sandbox home> HERDR_THREADS_JUDGE_PI='<argv>' node test/live/proposal.ts --port 17752 --by-thread --pi '<argv>' [lib.ts options]
// Without HERDR_THREADS_JUDGE_PI, a stand-in judge accepts a title that says "accept".
// Known to fail: SIGKILL from outside. With that stand-in judge, its second call (the dismiss)
// is killed by a signal from outside about 150 ms after it starts, while the branch's Pi as judge
// passes in both modes; see REPORT-phase2d.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ok, options, setup } from "./lib.ts";

const o = options();
let standIn: string | null = null;
if (!process.env.HERDR_THREADS_JUDGE_PI) {
  standIn = mkdtempSync(join(tmpdir(), "kanban-proposal-judge-"));
  // The proposal's line is "The proposal: p<n> <title as JSON>".
  writeFileSync(join(standIn, "judge.mjs"), [
    'const line = (process.argv.at(-1).split("The proposal: ")[1] ?? "").split("\\n")[0];',
    "const accept = /accept/i.test(line);",
    'console.log(JSON.stringify({ accept, reason: accept ? "It stands on its own and no open thread covers it." : "It is a step of the proposing thread\'s own task." }));',
  ].join("\n"));
  process.env.HERDR_THREADS_JUDGE_PI = JSON.stringify([process.execPath, join(standIn, "judge.mjs")]);
}
const s = await setup(o);
const sh = (cmd: string) => execFileSync("sh", ["-c", cmd], { encoding: "utf8" }).trim();
try {
  const tag = Date.now().toString(36);
  const parent = await s.startThread(`Proposal check ${tag}`, "An automated check of the registry, not real work.");
  const slug = parent.thread.slug;
  ok(`thread ${slug} (card ${parent.id}) in ${parent.thread.terminal}`);

  if (!o.flags.has("--by-thread")) {
    for (const title of [`Accept: index the users table ${tag}`, `Dismiss: restyle the button ${tag}`]) {
      const out = sh(`${s.cli} propose ${parent.id} --title '${title}' --brief 'An automated check: a task apart from the parent.' --after ${parent.id}`);
      ok(`propose: ${out}`);
    }
  }
  let ps: any[] = [];
  for (let i = 0; i < 360; i++) {
    ps = (await s.api("GET", "/proposals")).filter((p: any) => p.parent === parent.id);
    if (ps.length >= 2 && ps.every((p: any) => p.state !== "judging")) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(ps.length, 2, `two proposals from ${parent.id}: ${JSON.stringify(ps)}\n${s.logs()}`);
  const acc = ps.find((p) => /^accept/i.test(p.title)), dis = ps.find((p) => /^dismiss/i.test(p.title));
  assert.equal(acc?.state, "accepted", `${JSON.stringify(acc)}\n${s.logs()}`);
  assert.equal(dis?.state, "dismissed", JSON.stringify(dis));
  assert.ok(acc.decidedBy === "judge" && dis.decidedBy === "judge" && dis.reason && !dis.card);
  const made = await s.api("GET", `/cards/${acc.card}`);
  assert.equal(made.column, "todo");
  assert.equal(made.launch, "thread");
  assert.ok(made.prompt.includes(`Proposed by @${slug} (card ${parent.id})`), made.prompt);
  ok(`${acc.id} accepted by the judge: card ${made.id} in Up next, "${made.prompt.split("\n").at(-1)}"`);
  ok(`${dis.id} dismissed by the judge: ${dis.reason}`);
  ok(`proposals:\n${sh(`${s.cli} proposals`)}`);

  const off = sh(`${s.cli} proposal ${acc.id} dismiss 'Not now'`);
  ok(`proposal ${acc.id} dismiss: ${off}`);
  assert.equal((await s.api("GET", `/cards/${made.id}`).catch((e: Error) => e.message)), `GET /cards/${made.id}: no card ${made.id}`);
  const on = sh(`${s.cli} proposal ${dis.id} accept`);
  ok(`proposal ${dis.id} accept: ${on}`);
  const after = await s.api("GET", "/proposals");
  const [a2, d2] = [after.find((p: any) => p.id === acc.id), after.find((p: any) => p.id === dis.id)];
  assert.deepEqual([a2.state, a2.decidedBy, a2.overridden, a2.card], ["dismissed", "arthur", true, null]);
  assert.deepEqual([d2.state, d2.decidedBy, d2.overridden], ["accepted", "arthur", true]);
  const second = await s.api("GET", `/cards/${d2.card}`);
  assert.ok(second.column === "todo" && second.prompt.includes(`@${slug}`) && /Accepted by the person/.test(second.prompt), JSON.stringify(second));
  ok(`both reversed: ${acc.id} dismissed (card ${made.id} removed), ${dis.id} accepted (card ${second.id} in Up next)`);
} catch (e) {
  console.error(s.logs());
  throw e;
} finally {
  await s.teardown();
  if (standIn) rmSync(standIn, { recursive: true, force: true });
}
