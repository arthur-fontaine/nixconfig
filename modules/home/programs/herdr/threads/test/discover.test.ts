// Which repos a daemon knows: Herdr's spaces add them, unless it is a test's (discover: false).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Kanban } from "../src/kanban.ts";

function repo(at: string) {
  execFileSync("git", ["init", "-q", at]);
  return at;
}

async function projectsSeen(discover: boolean | undefined) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "kanban-discover-")));
  const prev = process.env.HERDR_APP_HOME;
  const inSpace = repo(join(tmp, "in-space")), given = repo(join(tmp, "given"));
  const k = new Kanban({
    dir: join(tmp, "state"), log: () => {}, ram: async () => 64, discover,
    herdr: { ls: async () => [{ id: "s1", name: "x", folder: inSpace, machine: null, tabs: [] }] },
  });
  try {
    await k.addProject(given);
    await k.refresh();
    return k.projects().map((p) => p.name).sort();
  } finally {
    await k.settled();
    await k.store.flush();
    if (prev === undefined) delete process.env.HERDR_APP_HOME; else process.env.HERDR_APP_HOME = prev;
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("by default, Herdr's spaces add their repos", async () => {
  assert.deepEqual(await projectsSeen(undefined), ["given", "in-space"]);
});

test("without discovery, a daemon knows only the projects it was given", async () => {
  assert.deepEqual(await projectsSeen(false), ["given"]);
});
