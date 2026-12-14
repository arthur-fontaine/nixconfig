import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kanban } from "../src/kanban.ts";
import { Store, StoreError } from "../src/store.ts";
import { localApi } from "../src/local-api.ts";
import { cli } from "../src/cli.ts";

function withDir(fn: (dir: string) => void | Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "kanban-factors-"));
    try { await fn(dir); } finally {
      await new Promise((r) => setTimeout(r, 50));
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

// A kanban that never reaches Herdr nor hc: `started` has each thread it opened.
function kanban(dir: string) {
  const started: string[] = [];
  const k = new Kanban({
    dir, log: () => {}, ram: async () => 64, home: dir,
    herdr: {
      ls: async () => null,
    },
    threads: {
      open: async (slug) => { started.push(slug); return { terminal: `t-${started.length}`, space: "s" }; },
      running: async () => true, focus: async () => {}, terminals: async () => [], kill: async () => {},
    },
  });
  return { k, started };
}

test("a card's factors are set by hand, and nothing sets them otherwise", withDir((dir) => {
  const s = new Store(dir);
  const c = s.create({ title: "x", prompt: "p" });
  assert.equal(c.factors, null);
  assert.deepEqual(s.update(c.id, { factors: { exclusive: ["heavy-build"] } }).factors, { ramGB: 0, exclusive: ["heavy-build"], after: [], when: [], notes: "" });
  assert.deepEqual(s.update(c.id, { factors: { ramGB: 6 } }).factors, { ramGB: 6, exclusive: ["heavy-build"], after: [], when: [], notes: "" });
  assert.deepEqual(s.update(c.id, { factors: { after: ["@k3", "k3"], when: ["  when the  CI is green ", ""] } }).factors,
    { ramGB: 6, exclusive: ["heavy-build"], after: ["k3"], when: ["when the CI is green"], notes: "" });
  s.update(c.id, { title: "y" });
  assert.equal(s.get(c.id)!.factors!.ramGB, 6);
}));

test("a prompt change keeps the factors the person set", withDir((dir) => {
  const s = new Store(dir);
  const c = s.create({ title: "x", prompt: "p" });
  s.update(c.id, { factors: { ramGB: 2 } });
  s.update(c.id, { prompt: "something else" });
  assert.equal(s.get(c.id)!.factors!.ramGB, 2);
}));

test("exclusive names are deduplicated", withDir((dir) => {
  const s = new Store(dir);
  const c = s.create({ title: "x" });
  assert.deepEqual(s.update(c.id, { factors: { exclusive: ["docker", "docker", "my-gpu"] } }).factors!.exclusive, ["docker", "my-gpu"]);
}));

test("bad factors are refused, and a card has no estimate to set", withDir((dir) => {
  const s = new Store(dir);
  const c = s.create({ title: "x" });
  const bad: any[] = [
    { estimate: 250_000 },
    { factors: null }, { factors: [] }, { factors: { ramGB: -1 } }, { factors: { ramGB: 513 } }, { factors: { ramGB: "2" } },
    { factors: { exclusive: "ios-simulator" } }, { factors: { exclusive: ["iOS Simulator"] } }, { factors: { exclusive: [""] } },
    { factors: { exclusive: ["x".repeat(41)] } }, { factors: { exclusive: [3] } }, { factors: { notes: "mine" } }, { factors: { manual: [] } },
    { factors: { after: "k1" } }, { factors: { after: ["thread-slug"] } }, { factors: { when: "soon" } }, { factors: { when: ["x".repeat(301)] } },
    { factors: { when: ["a", "b", "c", "d", "e", "f"] } },
  ];
  for (const b of bad) assert.throws(() => s.update(c.id, b), StoreError, JSON.stringify(b));
  assert.equal(s.get(c.id)!.factors, null);
  assert.throws(() => s.create({ title: "n", factors: { ramGB: -1 } } as any), StoreError);
}));

test("a To-do card created with its factors waits for them: they are there before the first pass (k53)", withDir(async (dir) => {
  const { k, started } = kanban(dir);
  const a = k.create({ title: "first" });
  const b = k.create({ title: "second", column: "todo", factors: { after: [a.id], ramGB: 2 } });
  assert.deepEqual(b.factors, { ramGB: 2, exclusive: [], after: [a.id], when: [], notes: "" });
  await k.settled();
  assert.equal(k.store.get(b.id)!.column, "todo");
  assert.match(k.store.get(b.id)!.waiting.join(), new RegExp(`after ${a.id}`));
  assert.deepEqual(started, []);
  k.stop();
}));

test("a started card refuses after and when, which would do nothing; the rest still changes", withDir(async (dir) => {
  const s = new Store(dir);
  const c = s.create({ title: "x", column: "in_progress" });
  for (const f of [{ after: ["k9"] }, { when: ["later"] }, { exclusive: ["docker"], after: ["k9"] }]) {
    assert.throws(() => s.update(c.id, { factors: f }), (e: any) => e instanceof StoreError && e.status === 409 && /already started/.test(e.message), JSON.stringify(f));
  }
  assert.equal(s.get(c.id)!.factors, null);
  assert.deepEqual(s.update(c.id, { factors: { exclusive: ["docker"], ramGB: 2, after: [], when: [] } }).factors, { ramGB: 2, exclusive: ["docker"], after: [], when: [], notes: "" });
  // Not started yet, or done (it may go back to To-do): taken.
  const d = s.create({ title: "y", column: "done" });
  assert.deepEqual(s.update(d.id, { factors: { ramGB: 1 } }).factors!.ramGB, 1);
}));

test("PATCH /api/cards/:id takes the factors and refuses bad ones; there is no estimate route", withDir(async (dir) => {
  const { k } = kanban(dir);
  const id = k.store.create({ title: "x" }).id;
  const server = localApi(k, { onSettings: async () => {}, mcp: () => ({ enabled: false, listening: false, port: 0, error: null }) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as any).port;
  const url = `http://127.0.0.1:${port}/api/cards/${id}`;
  const patch = (body: unknown) => fetch(url, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const ok = await patch({ factors: { ramGB: 2, exclusive: ["heavy-build"] } });
    assert.equal(ok.status, 200);
    const c = await ok.json() as any;
    assert.deepEqual(c.factors, { ramGB: 2, exclusive: ["heavy-build"], after: [], when: [], notes: "" });
    assert.equal("estimate" in c, false);
    const bad = await patch({ factors: { ramGB: 1000 } });
    assert.equal(bad.status, 400);
    assert.match((await bad.json() as any).error, /ramGB/);
    assert.equal((await patch({ estimate: 5 })).status, 400);
    assert.notEqual((await fetch(`${url}/estimate`, { method: "POST" })).status, 202);
  } finally {
    k.stop();
    await new Promise((r) => server.close(r));
    await k.settled();
  }
}));

test("the CLI: add --todo gives the factors with the card; set --after on a started one is refused (k53)", withDir(async (dir) => {
  const { k, started } = kanban(dir);
  const running = k.store.create({ title: "running", column: "in_progress" });
  const first = k.store.create({ title: "first" });
  const server = localApi(k, { onSettings: async () => {}, mcp: () => ({ enabled: false, listening: false, port: 0, error: null }) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  const log = console.log;
  console.log = () => {};
  try {
    await cli(["--url", url, "add", "second", "--todo", "--thread", "--after", first.id, "--when", "the CI is green"]);
    const b = k.store.cards().at(-1)!;
    assert.equal(b.title, "second");
    assert.deepEqual([b.factors!.after, b.factors!.when], [[first.id], ["the CI is green"]]);
    await k.settled();
    assert.equal(k.store.get(b.id)!.column, "todo");
    assert.deepEqual(started, []);
    await assert.rejects(cli(["--url", url, "set", running.id, "--after", first.id]), /already started/);
    const patched = await fetch(`${url}/api/cards/${running.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ factors: { when: ["later"] } }) });
    assert.equal(patched.status, 409);
    assert.equal(k.store.get(running.id)!.factors, null);
  } finally {
    console.log = log;
    k.stop();
    await new Promise((r) => server.close(r));
    await k.settled();
  }
}));

test("a card waiting on ios-simulator starts once that resource is removed", withDir(async (dir) => {
  const { k, started } = kanban(dir);
  k.store.setProjects([{ key: "a", name: "A", root: "/a" }, { key: "b", name: "B", root: "/b" }]);
  const holder = k.store.create({ title: "holder", project: "a", column: "in_progress" });
  k.store.update(holder.id, { factors: { exclusive: ["ios-simulator"] } });
  // No project: its thread lives under ~/.herdr/threads, here under dir.
  const id = k.store.create({ title: "waits" }).id;
  k.store.update(id, { column: "todo", factors: { ramGB: 6, exclusive: ["ios-simulator", "heavy-build"] } });
  await k.tick();
  assert.equal(k.store.get(id)!.column, "todo");
  assert.match(k.store.get(id)!.waiting.join(), /ios-simulator held by/);
  k.update(id, { factors: { exclusive: ["heavy-build"] } });
  await k.settled();
  assert.equal(k.store.get(id)!.column, "in_progress");
  assert.deepEqual(started, ["waits"]);
}));

test("a state file with Sonnet's estimates and the token budget reads without them", withDir(async (dir) => {
  writeFileSync(join(dir, "state.json"), JSON.stringify({
    next: 2, settings: { maxInProgress: 3, tokenBudget: 2_000_000, budgetWindowHours: 5, defaultEstimate: 100_000 }, projects: [], clients: [],
    cards: [{ id: "k1", title: "old", prompt: "", project: null, priority: 1, estimate: 1000, estimating: true,
      factors: { ramGB: 2, exclusive: ["docker"], notes: "", manual: ["estimate"] }, column: "todo", createdAt: 1, updatedAt: 1, movedAt: 1,
      startedAt: null, orchestrator: null, review: null, waiting: [], error: null }],
  }));
  const s = new Store(dir);
  const c = s.get("k1") as any;
  assert.equal("estimate" in c || "estimating" in c, false);
  assert.deepEqual(c.factors, { ramGB: 2, exclusive: ["docker"], after: [], when: [], notes: "" });
  // The in-progress limit is gone (A10): a state that had it reads without it.
  assert.deepEqual(s.settings(), { minFreeRamGB: 4, mcpEnabled: false });
  assert.throws(() => s.setSettings({ maxInProgress: 2 } as any), StoreError);
  assert.throws(() => s.setSettings({ tokenBudget: 1 } as any), StoreError);
  s.update("k1", { title: "renamed" });
  await s.flush();
  assert.doesNotMatch(readFileSync(join(dir, "state.json"), "utf8"), /estimat|tokenBudget|budgetWindowHours|defaultEstimate|maxInProgress/);
}));
