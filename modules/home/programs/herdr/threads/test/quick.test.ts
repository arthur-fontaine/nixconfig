// Quick-threads (E23): a thread with no project, started at once, cleared after three days
// answered unless kept. The clearing is the first code that acts alone, so its reach is tested
// against the person's own state, copied.
import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Kanban } from "../src/kanban.ts";
import { QUICK_TTL_MS, clearable, quickTitle } from "../src/quick.ts";
import type { HcTerminal } from "../src/thread.ts";
import type { Card } from "../src/types.ts";

const DAY = 24 * 3600_000;
const T0 = 1_800_000_000_000;

function daemon(o: { state?: string; now: () => number }) {
  const dir = mkdtempSync(join(tmpdir(), "kanban-quick-"));
  const home = mkdtempSync(join(tmpdir(), "kanban-quick-home-"));
  if (o.state) copyFileSync(o.state, join(dir, "state.json"));
  const hc = { terminals: [] as HcTerminal[], opened: [] as { slug: string; folder: string; argv: string[] }[], killed: [] as string[] };
  const k = new Kanban({
    dir, home, log: () => {}, ram: async () => 64, now: o.now, discover: false, pi: ["fake-pi"],
    herdr: { ls: async () => null, send: async () => {}, start: async () => { throw new Error("no"); } },
    threads: {
      open: async (slug, folder, argv) => { hc.opened.push({ slug, folder, argv }); return { terminal: `t${hc.opened.length}`, space: null }; },
      running: async () => false, focus: async () => {},
      terminals: async () => hc.terminals.map((t) => ({ ...t })),
      kill: async (t) => { hc.killed.push(t); },
    },
  });
  const done = async () => { await k.settled(); await k.store.flush(); rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); };
  return { k, hc, dir, home, done };
}
const live = (address: string, status: string | null): HcTerminal => ({ address, parent: null, status, name: null, state: "live" });

test("clearable: only an explicit quick-thread, in progress, answered for 3 days, not kept, not cleared", () => {
  const q = (o = {}) => ({ column: "in_progress" as const, quick: { kept: false, answeredAt: T0, clearedAt: null, ...o } });
  const at = T0 + QUICK_TTL_MS;
  assert.equal(clearable(q(), at), true);
  assert.equal(clearable(q(), at - 1), false);
  assert.equal(clearable(q({ kept: true }), at + DAY), false);
  assert.equal(clearable(q({ clearedAt: T0 }), at + DAY), false);
  assert.equal(clearable(q({ answeredAt: null }), at + 99 * DAY), false);
  assert.equal(clearable({ ...q(), column: "review" }, at + DAY), false);
  assert.equal(clearable({ column: "in_progress", quick: null }, at + 99 * DAY), false);
  assert.equal(clearable({ column: "in_progress", quick: undefined as any }, at + 99 * DAY), false);
  assert.equal(clearable({ column: "in_progress", quick: true as any }, at + 99 * DAY), false);
});

test("a quick title is the first line, cut", () => {
  assert.equal(quickTitle("  why is the sky blue?\nmore"), "why is the sky blue?");
  assert.equal(quickTitle("x".repeat(200)).length, 80);
});

test("quick starts a thread at once: no project, its own folder, no Up next, no review", async () => {
  const { k, hc, home, done } = daemon({ now: () => T0 });
  try {
    const c = k.quick("what does git rebase --onto do?");
    assert.equal(c.column, "in_progress");
    assert.equal(c.project, null);
    assert.deepEqual(c.quick, { kept: false, answeredAt: null, clearedAt: null });
    await k.settled();
    assert.equal(hc.opened.length, 1);
    assert.equal(hc.opened[0]!.folder, join(home, ".herdr", "threads", hc.opened[0]!.slug));
    assert.match(hc.opened[0]!.argv.at(-1)!, /quick thread/);
    assert.equal(k.store.get(c.id)!.thread?.terminal, "t1");
    await assert.rejects(k.review(c.id, "x"), (e: any) => e.status === 409);
    assert.throws(() => k.quick("  "), (e: any) => e.status === 400);
  } finally { await done(); }
});

test("answered while its Pi is idle, running again when it works; keep needs an answer; kept is never cleared", async () => {
  let now = T0;
  const { k, hc, done } = daemon({ now: () => now });
  try {
    const c = k.quick("q");
    await k.settled();
    hc.terminals = [live("t1", "working")];
    await k.tick();
    assert.equal(k.store.get(c.id)!.quick!.answeredAt, null);
    assert.throws(() => k.keep(c.id), (e: any) => e.status === 409);
    hc.terminals = [live("t1", "blocked")];
    await k.tick();
    assert.equal(k.store.get(c.id)!.needsYou, true);
    assert.equal(k.store.get(c.id)!.quick!.answeredAt, null);
    hc.terminals = [live("t1", "idle")];
    await k.tick();
    assert.equal(k.store.get(c.id)!.quick!.answeredAt, T0);
    // 2 days later: still there. A follow-up resets the clock.
    now = T0 + 2 * DAY; await k.tick();
    assert.equal(k.store.get(c.id)!.column, "in_progress");
    hc.terminals = [live("t1", "working")]; await k.tick();
    assert.equal(k.store.get(c.id)!.quick!.answeredAt, null);
    hc.terminals = [live("t1", "done")]; await k.tick();
    assert.equal(k.store.get(c.id)!.quick!.answeredAt, T0 + 2 * DAY);
    // Kept: 10 days on, nothing happens.
    k.keep(c.id);
    now = T0 + 12 * DAY; await k.tick();
    assert.equal(k.store.get(c.id)!.column, "in_progress");
    assert.equal(k.store.get(c.id)!.quick!.clearedAt, null);
  } finally { await done(); }
});

test("3 days answered, not kept: cleared by archiving; the folder, the terminal and the card stay", async () => {
  let now = T0;
  const { k, hc, home, done } = daemon({ now: () => now });
  try {
    const c = k.quick("q");
    await k.settled();
    const folder = k.store.get(c.id)!.thread!.folder;
    hc.terminals = [live("t1", "idle")];
    await k.tick();
    now = T0 + 3 * DAY - 1; await k.tick();
    assert.equal(k.store.get(c.id)!.quick!.clearedAt, null);
    now = T0 + 3 * DAY + 1; await k.tick();
    const cleared = k.store.get(c.id)!;
    assert.equal(cleared.quick!.clearedAt, now);
    assert.equal(cleared.column, "done");
    assert.ok(existsSync(folder), "its folder is kept");
    assert.deepEqual(hc.killed, [], "no terminal is closed");
    assert.throws(() => k.keep(c.id), (e: any) => e.status === 409);
    assert.ok(readdirSync(join(home, ".herdr", "threads")).length === 1);
  } finally { await done(); }
});

// The person's own state, copied: a daemon four days later touches no card of it.
const REAL = join(homedir(), ".local/share/herdr-kanban/state.json");
test("a copy of the real state, four days later: no existing card moves, no folder goes", { skip: !existsSync(REAL) && "no real state here" }, async () => {
  const d = mkdtempSync(join(tmpdir(), "kanban-quick-copy-"));
  const copy = join(d, "state.json");
  copyFileSync(REAL, copy);
  const before = JSON.parse(readFileSync(copy, "utf8")).cards as Card[];
  const ls = (p: string) => (existsSync(p) ? readdirSync(p).sort() : []);
  const folders = { threads: ls(join(homedir(), ".herdr/threads")), worktrees: ls(join(homedir(), ".herdr/worktrees")) };
  const { k, done } = daemon({ state: copy, now: () => Date.now() + 4 * DAY });
  try {
    assert.equal(before.some((c: any) => c.quick), false, "no card of the real state is a quick thread");
    // What a pass does before it starts anything: reads hc, then clears.
    assert.deepEqual(k.sweepQuick(), []);
    const seen = (c: any) => ({ id: c.id, column: c.column, movedAt: c.movedAt, startedAt: c.startedAt, thread: c.thread, project: c.project });
    assert.deepEqual(k.store.cards().map(seen), before.map(seen));
    assert.ok(k.store.cards().every((c) => c.quick === null));
    // A quick-thread added to that state, answered five days ago, is the only card cleared.
    const q = k.store.create({ title: "q", column: "todo" });
    k.store.patch(q.id, { column: "in_progress", quick: { kept: false, answeredAt: Date.now() - DAY, clearedAt: null } });
    assert.deepEqual(k.sweepQuick(), [q.id]);
    assert.deepEqual(k.store.cards().filter((c) => c.id !== q.id).map(seen), before.map(seen));
    // Even one old card made to look quick-ish by accident (a truthy flag, answered long ago, in progress) isn't cleared if it isn't the explicit object.
    const any = k.store.cards()[0];
    if (any) { any.column = "in_progress"; (any as any).quick = true; assert.deepEqual(k.sweepQuick(), []); }
    assert.deepEqual({ threads: ls(join(homedir(), ".herdr/threads")), worktrees: ls(join(homedir(), ".herdr/worktrees")) }, folders);
  } finally { await done(); rmSync(d, { recursive: true, force: true }); }
});
