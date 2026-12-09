// E14: a To-do card starts on its requirements, with no limit on how many run; the Backlog never
// starts on its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kanban } from "../src/kanban.ts";
import type { ThreadHost } from "../src/thread.ts";

function setup(ram = 64) {
  const dir = mkdtempSync(join(tmpdir(), "kanban-req-"));
  const opened: string[] = [];
  const host: ThreadHost = {
    async open(slug) { opened.push(slug); return { terminal: `t${opened.length}`, space: null }; },
    async running() { return false; }, async focus() {}, async terminals() { return []; }, async kill() {},
  };
  const mem = { free: ram };
  const k = new Kanban({
    dir, log: () => {}, ram: async () => mem.free, threads: host, home: join(dir, "home"),
    herdr: { ls: async () => null, send: async () => { throw new Error("no"); }, start: async () => { throw new Error("no"); } },
  });
  return { k, opened, mem, done: async () => { await k.settled(); await k.store.flush(); rmSync(dir, { recursive: true, force: true }); } };
}

test("a Backlog card never starts on its own, with or without requirements", async () => {
  const { k, opened, done } = setup();
  try {
    const plain = k.create({ title: "idea", launch: "thread" });
    const needy = k.create({ title: "later", launch: "thread" });
    k.update(needy.id, { factors: { ramGB: 1, when: ["when it's sunny"] } });
    for (let i = 0; i < 3; i++) await k.tick();
    await k.settled();
    assert.deepEqual(opened, []);
    assert.equal(k.store.get(plain.id)!.column, "backlog");
    assert.deepEqual(k.store.get(needy.id)!.requirements, []);
  } finally { await done(); }
});

test("a To-do card with a RAM requirement waits, then starts once it holds", async () => {
  const { k, opened, mem, done } = setup(10);
  try {
    const c = k.create({ title: "heavy build", launch: "thread" });
    k.update(c.id, { factors: { ramGB: 8 } });
    k.move(c.id, "todo");
    await k.settled();
    const waiting = k.store.get(c.id)!;
    assert.equal(waiting.column, "todo");
    assert.deepEqual(waiting.requirements, [{ kind: "ram", what: "12 GB free", state: "unmet", reason: "RAM: 10 GB free, needs 12 GB", at: null }]);
    assert.deepEqual(waiting.waiting, ["RAM: 10 GB free, needs 12 GB"]);
    mem.free = 20;
    await k.tick();
    await k.settled();
    assert.equal(k.store.get(c.id)!.column, "in_progress");
    assert.deepEqual(k.store.get(c.id)!.requirements, []);
    assert.deepEqual(opened, ["heavy-build"]);
  } finally { await done(); }
});

test("many To-do cards start together when nothing holds them back", async () => {
  const { k, opened, done } = setup();
  try {
    for (let i = 0; i < 6; i++) k.create({ title: `task ${i}`, launch: "thread", column: "todo" });
    await k.settled();
    assert.equal(opened.length, 6);
    assert.equal(k.store.cards().filter((c) => c.column === "in_progress").length, 6);
  } finally { await done(); }
});

test("Start (In progress by hand) goes past the requirements", async () => {
  const { k, opened, done } = setup(1);
  try {
    const c = k.create({ title: "now", launch: "thread" });
    k.update(c.id, { factors: { ramGB: 64, after: ["k99"], when: ["never"] } });
    k.move(c.id, "in_progress");
    for (let i = 0; i < 100 && !opened.length; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(opened, ["now"]);
  } finally { await done(); }
});
