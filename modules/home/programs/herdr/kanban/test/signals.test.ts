// A thread's signals (E12): status, claim and release, through the store, the API and the CLI.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kanban } from "../src/kanban.ts";
import { localApi } from "../src/local-api.ts";
import { cli } from "../src/cli.ts";
import { plan } from "../src/scheduler.ts";
import { DEFAULT_SETTINGS } from "../src/types.ts";

function withKanban(fn: (k: Kanban) => void | Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "kanban-signals-"));
    const k = new Kanban({
      dir, log: () => {}, ram: async () => 64,
      herdr: { ls: async () => null, send: async () => {}, start: async () => { throw new Error("no"); } },
      threads: { open: async () => ({ terminal: "t1", space: null }), terminals: async () => [], kill: async () => {} },
    });
    try { await fn(k); } finally {
      await k.settled();
      await k.store.flush();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}
const running = (k: Kanban, title: string) => {
  const c = k.store.create({ title });
  return k.store.patch(c.id, { column: "in_progress", startedAt: 1 });
};

test("a status is one sentence on the card, cut short and on one line", withKanban((k) => {
  const c = running(k, "a");
  assert.equal(k.status(c.id, "  Reading\nthe login code  ").line, "Reading the login code");
  assert.equal(k.status(c.id, "x".repeat(400)).line!.length, 300);
  assert.throws(() => k.status(c.id, " "), /one sentence/);
  assert.equal(k.store.get(c.id)!.column, "in_progress");
}));

test("a claim is refused while another running card holds the resource, by claim or by its factors", withKanban((k) => {
  const a = running(k, "a"), b = running(k, "b"), c = running(k, "c");
  assert.deepEqual(k.claim(a.id, "ios-simulator").claims, ["ios-simulator"]);
  assert.deepEqual(k.claim(a.id, "ios-simulator").claims, ["ios-simulator"]);
  assert.throws(() => k.claim(b.id, "ios-simulator"), (e: any) => e.status === 409 && /held by k1/.test(e.message));
  k.store.update(c.id, { factors: { exclusive: ["heavy-build"] } });
  assert.throws(() => k.claim(b.id, "heavy-build"), /held by k3/);
  assert.throws(() => k.claim(b.id, "iOS Simulator"), /isn't a resource name/);
  const idle = k.store.create({ title: "idle" });
  assert.throws(() => k.claim(idle.id, "docker"), /isn't in progress/);
}));

test("release gives back one resource or all; leaving In progress gives them all back", withKanban(async (k) => {
  const a = running(k, "a");
  k.claim(a.id, "docker"); k.claim(a.id, "browser");
  assert.deepEqual(k.release(a.id, "docker").claims, ["browser"]);
  k.claim(a.id, "docker");
  assert.deepEqual(k.release(a.id).claims, []);
  for (const leave of [(id: string) => k.review(id, "done"), (id: string) => k.move(id, "backlog"), (id: string) => k.move(id, "done")]) {
    const c = running(k, "x");
    k.claim(c.id, "docker");
    await leave(c.id);
    assert.deepEqual(k.store.get(c.id)!.claims, [], k.store.get(c.id)!.column);
  }
}));

test("the scheduler holds back a To-do card needing a resource a thread claimed", withKanban((k) => {
  const a = running(k, "a");
  k.claim(a.id, "ios-simulator");
  const todo = k.store.create({ title: "t", project: "p", column: "todo" });
  k.store.update(todo.id, { factors: { exclusive: ["ios-simulator"] } });
  const { start, waiting } = plan({ now: 2, settings: { ...DEFAULT_SETTINGS }, cards: k.store.cards(), freeRamGB: 64, orchestratorStatus: () => "idle" });
  assert.deepEqual(start, []);
  assert.deepEqual(waiting.get(todo.id), ["ios-simulator held by k1"]);
}));

test("herdr-kanban status, claim and release reach the daemon's API", withKanban(async (k) => {
  const server = localApi(k, { onSettings: async () => {}, mcp: () => ({ enabled: false, listening: false, port: 0, error: null }) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  const logs: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { logs.push(a.join(" ")); };
  try {
    const a = running(k, "a");
    await cli(["--url", url, "status", a.id, "Writing", "the", "fix"]);
    await cli(["--url", url, "claim", a.id, "docker"]);
    await cli(["--url", url, "release", a.id, "docker"]);
    const b = running(k, "b");
    await cli(["--url", url, "claim", b.id, "browser"]);
    await assert.rejects(cli(["--url", url, "claim", a.id, "browser"]), /browser is held by k2/);
  } finally {
    console.log = log;
    server.close();
  }
  assert.deepEqual(logs, ["k1: Writing the fix", "k1 holds docker", "k1 holds nothing", "k2 holds browser"]);
  assert.equal(k.store.get("k1")!.line, "Writing the fix");
}));
