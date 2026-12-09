// The registry sees a thread's workers (E13): hc's children of its terminal, needs-you when
// it is blocked, and the workers closed when it leaves In progress.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kanban } from "../src/kanban.ts";
import type { HcTerminal } from "../src/thread.ts";
import type { Card } from "../src/types.ts";

function withHc(fn: (k: Kanban, hc: { terminals: HcTerminal[]; killed: string[] }) => void | Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "kanban-workers-"));
    const hc = { terminals: [] as HcTerminal[], killed: [] as string[] };
    const k = new Kanban({
      dir, log: () => {}, ram: async () => 64,
      herdr: { ls: async () => null, send: async () => {}, start: async () => { throw new Error("no"); } },
      threads: {
        open: async () => ({ terminal: "t9", space: null }),
        terminals: async () => hc.terminals.map((t) => ({ ...t })),
        kill: async (t) => { hc.killed.push(t); hc.terminals = hc.terminals.filter((x) => x.address !== t); },
      },
    });
    try { await fn(k, hc); } finally {
      await k.settled();
      await k.store.flush();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

// A running card, a thread's when it has a terminal.
function running(k: Kanban, o: Partial<Card> = {}) {
  const c = k.store.create({ title: "x" });
  return k.store.patch(c.id, { column: "in_progress", startedAt: 1, ...o });
}
const thread = (terminal: string) => ({ launch: "thread" as const, thread: { slug: "s", folder: "/f", branch: null, terminal, space: null } });

const live = (address: string, parent: string | null, status: string | null = null, name: string | null = null): HcTerminal =>
  ({ address, parent, status, name, state: "live" });

test("a thread's workers are hc's children of its terminal; a blocked thread needs the person", withHc(async (k, hc) => {
  const a = running(k, thread("t1"));
  const b = running(k, thread("t2"));
  hc.terminals = [live("t1", null, "blocked"), live("t5", "t1", "working", "fix-tests"), live("t6", "t1"), live("t2", null, "working"), live("t7", "t3", "working")];
  await k.tick();
  assert.deepEqual(k.store.get(a.id)!.workers, [{ terminal: "t5", name: "fix-tests", status: "working" }, { terminal: "t6", name: null, status: null }]);
  assert.equal(k.store.get(a.id)!.needsYou, true);
  assert.deepEqual(k.store.get(b.id)!.workers, []);
  assert.equal(k.store.get(b.id)!.needsYou, false);
}));

test("a thread's review is refused while it has live workers, and goes through once they're stopped (O14)", withHc(async (k, hc) => {
  const a = running(k, thread("t1"));
  hc.terminals = [live("t1", null), live("t5", "t1", "working", "fix-tests"), live("t6", "t1"), live("t7", "t2"), live("t8", null)];
  await assert.rejects(k.review(a.id, "done"), (e: any) => e.status === 409 && /t5 \(fix-tests\), t6/.test(e.message) && /hc kill/.test(e.message));
  assert.equal(k.store.get(a.id)!.column, "in_progress");
  assert.deepEqual(hc.killed, [], "the registry kills nothing on a refused review");
  // The thread stops its own workers; others' children don't count.
  hc.terminals = hc.terminals.filter((t) => t.parent !== "t1");
  await k.review(a.id, "done");
  await k.settled();
  assert.equal(k.store.get(a.id)!.column, "review");
  assert.deepEqual(hc.killed, []);
}));

test("a review goes through when hc can't be read: the reap is the safety net", withHc(async (k, hc) => {
  const a = running(k, thread("t1"));
  let reads = 0;
  (k as any).threads.terminals = async () => (reads++ === 0 ? null : hc.terminals.map((t) => ({ ...t })));
  hc.terminals = [live("t1", null), live("t5", "t1")];
  await k.review(a.id, "done");
  await k.settled();
  assert.equal(k.store.get(a.id)!.column, "review");
  assert.deepEqual(hc.killed, ["t5"], "the reap closed the worker the review couldn't see");
}));

test("stop (to Backlog), Done and delete reap too; other moves don't", withHc(async (k, hc) => {
  for (const [i, leave] of [(id: string) => k.move(id, "backlog"), (id: string) => k.move(id, "done"), (id: string) => k.remove(id)].entries()) {
    const t = `t${10 + i}`;
    const c = running(k, thread(t));
    hc.terminals.push(live(`w${i}`, t));
    leave(c.id);
    await k.settled();
    assert.ok(hc.killed.includes(`w${i}`), `case ${i}`);
  }
  const d = running(k, thread("t20"));
  hc.terminals.push(live("w9", "t20"));
  k.update(d.id, { title: "renamed" });
  await k.settled();
  assert.ok(!hc.killed.includes("w9"));
}));

test("a card without a thread terminal reaps nothing, whatever runs without a parent", withHc(async (k, hc) => {
  hc.terminals = [live("t1", null), live("t2", null), live("t3", "t1")];
  const orch = running(k, { orchestrator: { terminal: "t1", name: "app-project-orchestrator", space: null } });
  const empty = running(k, { launch: "thread", thread: { slug: "s", folder: "/f", branch: null, terminal: "", space: null } });
  const none = running(k, { launch: "thread", thread: null });
  for (const c of [orch, empty, none]) await k.review(c.id, "done");
  await k.settled();
  assert.deepEqual(hc.killed, []);
}));
