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
  // The project spaces the sidebar recorded: one more repo Herdr knows.
  const home = join(tmp, "herdr-app");
  mkdirSync(home);
  const recorded = repo(join(tmp, "recorded"));
  writeFileSync(join(home, "shared.json"), JSON.stringify({ "nix.orchestrators": { [JSON.stringify([null, join(recorded, ".git")])]: "s9" } }));
  process.env.HERDR_APP_HOME = home;
  const inSpace = repo(join(tmp, "in-space")), given = repo(join(tmp, "given"));
  const k = new Kanban({
    dir: join(tmp, "state"), log: () => {}, ram: async () => 64, discover,
    herdr: { ls: async () => [{ id: "s1", name: "x", folder: inSpace, machine: null, tabs: [] }], send: async () => {}, start: async () => { throw new Error("no"); } },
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

test("by default, Herdr's spaces and project spaces add their repos", async () => {
  assert.deepEqual(await projectsSeen(undefined), ["given", "in-space", "recorded"]);
});

test("without discovery, a daemon knows only the projects it was given", async () => {
  assert.deepEqual(await projectsSeen(false), ["given"]);
});
