// O15: a card that starts again (back from Review or Backlog) never gets a second
// `pi --name <slug>`: its Pi still running is shown, a closed one is resumed from its session.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kanban } from "../src/kanban.ts";
import { programRuns, type ThreadHost } from "../src/thread.ts";

test("a thread's program runs while starting and running; not once only the tab's shell is left", () => {
  // As `hc get --json` showed them on Herdr's sandbox, for `sh -c "sleep 4"` in a tab.
  const argv = ["/bin/zsh", "-lic", '"$@"; exec "$0" -li', "/bin/zsh", "sh", "-c", "sleep 4"];
  assert.equal(programRuns({ state: "live", pid: 84489, argv }), true, "starting: no foreground yet");
  assert.equal(programRuns({ state: "live", pid: 84489, argv, foreground: { pid: 84489, argv } }), true, "the shell, still launching");
  assert.equal(programRuns({ state: "live", pid: 84489, argv, foreground: { pid: 84554, argv: ["sleep", "4"] } }), true);
  assert.equal(programRuns({ state: "live", pid: 84489, argv, foreground: { pid: 84489, argv: ["/bin/zsh", "-li"] } }), false, "exited");
  assert.equal(programRuns({ state: "finished", pid: 84489, argv }), false);
});

test("a tab Herdr restored after a restart, a bare shell without its program: not running", () => {
  // As `hc get --json` showed t1p5 after a restart: the tab's own argv is a login shell.
  const argv = ["/bin/zsh", "-l"];
  assert.equal(programRuns({ state: "live", pid: 4183, argv, foreground: { pid: 4183, argv } }), false, "only the shell");
  assert.equal(programRuns({ state: "live", pid: 4183, argv }), false, "a bare shell never starts a program");
  // Pi started by hand in that shell runs: a second one would break O15.
  assert.equal(programRuns({ state: "live", pid: 4183, argv, foreground: { pid: 4190, argv: ["pi"] } }), true);
});

test("a program hc runs without a shell is the terminal's own process: running, whatever argv it shows", () => {
  // As `hc get --json` showed t1pr, a `hc run -- pi …`: Pi blanks its arguments in ps.
  const argv = ["pi", "--approve", "--role", "worker", "brief"];
  assert.equal(programRuns({ state: "live", pid: 65599, argv, foreground: { pid: 65599, argv: ["pi", "", ""], name: "node" } }), true);
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "kanban-relaunch-"));
  const h = {
    opened: [] as { slug: string; argv: string[]; space: string | null | undefined }[],
    focused: [] as string[], killed: [] as string[],
    // What hc says of each terminal's program: true runs, false exited (or gone), null unknown.
    running: new Map<string, boolean | null>(),
  };
  const host: ThreadHost = {
    async open(slug, _folder, argv, space) {
      h.opened.push({ slug, argv, space });
      const terminal = `t${h.opened.length}`;
      h.running.set(terminal, true);
      return { terminal, space: space ?? `sp${h.opened.length}` };
    },
    async running(t) { return h.running.has(t) ? h.running.get(t)! : false; },
    async focus(t) { h.focused.push(t); },
    async terminals() { return []; },
    async kill(t) { h.killed.push(t); h.running.delete(t); },
  };
  const k = new Kanban({
    dir, log: () => {}, ram: async () => 64, threads: host, home: join(dir, "home"), cli: "hk",
    herdr: { ls: async () => null, send: async () => { throw new Error("no"); }, start: async () => { throw new Error("no"); } },
  });
  return { k, h, done: async () => { await k.settled(); await k.store.flush(); rmSync(dir, { recursive: true, force: true }); } };
}

async function started(k: Kanban, id: string, terminal: string) {
  for (let i = 0; i < 100 && k.store.get(id)!.thread?.terminal !== terminal; i++) await new Promise((r) => setTimeout(r, 10));
  await k.settled();
  return k.store.get(id)!;
}

test("a card back from Review whose Pi still runs: its thread is shown, nothing opens", async () => {
  const { k, h, done } = setup();
  try {
    const c = k.create({ title: "Fix it", launch: "thread" });
    k.move(c.id, "in_progress");
    const first = (await started(k, c.id, "t1")).thread!;
    await k.review(c.id, "done");
    k.move(c.id, "in_progress");
    await new Promise((r) => setTimeout(r, 50));
    await k.settled();
    assert.equal(h.opened.length, 1, "no second pi --name");
    assert.deepEqual(h.focused, ["t1"]);
    assert.deepEqual(k.store.get(c.id)!.thread, first);
    assert.equal(k.store.get(c.id)!.column, "in_progress");
  } finally { await done(); }
});

test("a card back from Backlog whose Pi exited: its session is resumed in its space, the old tab's shell closed", async () => {
  const { k, h, done } = setup();
  try {
    const c = k.create({ title: "Fix it", launch: "thread" });
    k.move(c.id, "in_progress");
    const first = (await started(k, c.id, "t1")).thread!;
    k.move(c.id, "backlog");
    h.running.set("t1", false); // Pi exited; hc keeps the tab's shell
    k.move(c.id, "todo"); // the scheduler starts it again (no condition)
    const again = (await started(k, c.id, "t2")).thread!;
    assert.equal(h.opened.length, 2);
    const argv = h.opened[1].argv;
    assert.deepEqual(argv.slice(0, 7), ["pi", "--name", first.slug, "--role", "thread", "--session-id", first.session]);
    assert.equal(argv[7], "--approve", "the resumed thread trusts its worktree too");
    assert.match(argv[8], /back in progress/);
    assert.doesNotMatch(argv[8], /^Card k1 \(/, "the brief is in the session already");
    assert.equal(h.opened[1].space, first.space, "back in its own space");
    assert.deepEqual(h.killed, ["t1"]);
    assert.deepEqual(again, { ...first, terminal: "t2" });
    assert.deepEqual(h.focused, []);
  } finally { await done(); }
});

test("when hc can't tell whether its Pi runs, nothing opens and the card waits in To-do", async () => {
  const { k, h, done } = setup();
  try {
    const c = k.create({ title: "Fix it", launch: "thread" });
    k.move(c.id, "in_progress");
    await started(k, c.id, "t1");
    k.move(c.id, "backlog");
    h.running.set("t1", null);
    k.move(c.id, "in_progress");
    for (let i = 0; i < 100 && !k.store.get(c.id)!.error; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(h.opened.length, 1);
    assert.equal(k.store.get(c.id)!.column, "todo");
    assert.match(k.store.get(c.id)!.error!, /can't tell whether/);
  } finally { await done(); }
});

test("a thread started before sessions were recorded starts afresh, with one now", async () => {
  const { k, h, done } = setup();
  try {
    const c = k.create({ title: "Old one", launch: "thread" });
    k.store.patch(c.id, { thread: { slug: "old-one", folder: "/x", branch: null, terminal: "t0", space: null, session: null } });
    h.running.set("t0", false);
    k.move(c.id, "in_progress");
    const t = (await started(k, c.id, "t1")).thread!;
    assert.match(String(t.session), /^[0-9a-f-]{36}$/);
    assert.match(h.opened[0].argv.at(-1)!, /^Card k1 \(/, "a fresh start gets the brief");
  } finally { await done(); }
});

test("open: an In progress card whose tab came back as a bare shell resumes its session there, in place", async () => {
  const { k, h, done } = setup();
  try {
    const c = k.create({ title: "Fix it", launch: "thread" });
    k.move(c.id, "in_progress");
    const first = (await started(k, c.id, "t1")).thread!;
    const startedAt = k.store.get(c.id)!.startedAt;
    h.running.set("t1", false); // the restart: Herdr restored t1 as /bin/zsh -l
    const [a, b] = await Promise.all([k.open(c.id), k.open(c.id)]);
    assert.equal(a, b, "two clicks share one open");
    assert.equal(a.how, "resumed");
    assert.equal(h.opened.length, 2, "one Pi more, not two");
    assert.deepEqual(h.opened[1].argv.slice(5, 7), ["--session-id", first.session]);
    assert.match(h.opened[1].argv[8], /reopened .*wait for the person/, "a click reopens it, the work doesn't restart");
    assert.equal(h.opened[1].space, first.space);
    assert.deepEqual(h.killed, ["t1"]);
    assert.deepEqual(h.focused, ["t2"], "the click shows it");
    const after = k.store.get(c.id)!;
    assert.deepEqual(after.thread, { ...first, terminal: "t2" });
    assert.equal(after.column, "in_progress");
    assert.equal(after.startedAt, startedAt);
  } finally { await done(); }
});

test("open: a new tab Herdr hasn't registered yet is focused once it is", async () => {
  const { k, h, done } = setup();
  try {
    const c = k.create({ title: "Fix it", launch: "thread" });
    k.move(c.id, "in_progress");
    await started(k, c.id, "t1");
    h.running.set("t1", false);
    let refused = 0;
    const focus = (k as any).threads.focus;
    (k as any).threads.focus = async (t: string) => { if (refused++ < 2) throw new Error(`no running terminal "${t}"`); return focus(t); };
    await k.open(c.id);
    assert.deepEqual(h.focused, ["t2"]);
  } finally { await done(); }
});

test("open: a running thread is only shown; a failure leaves the card in progress", async () => {
  const { k, h, done } = setup();
  try {
    const c = k.create({ title: "Fix it", launch: "thread" });
    k.move(c.id, "in_progress");
    await started(k, c.id, "t1");
    assert.equal((await k.open(c.id)).how, "focused");
    assert.equal(h.opened.length, 1);
    assert.deepEqual(h.focused, ["t1"]);
    h.running.set("t1", null);
    await assert.rejects(k.open(c.id), /can't tell whether/);
    assert.equal(k.store.get(c.id)!.column, "in_progress");
    const todo = k.create({ title: "Later", launch: "thread" });
    await assert.rejects(k.open(todo.id), /no thread in progress/);
  } finally { await done(); }
});
