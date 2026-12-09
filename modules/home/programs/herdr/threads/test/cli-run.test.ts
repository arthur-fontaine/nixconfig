import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("the CLI runs as a program: --help answers, and HERDR_KANBAN_PORT still reaches it", () => {
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  const help = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^herdr-threads: /);
  const env = { ...process.env, HERDR_KANBAN_PORT: "1" };
  delete env.HERDR_THREADS_PORT;
  const down = spawnSync(process.execPath, [cli, "ls"], { encoding: "utf8", env });
  assert.match(down.stderr, /127\.0\.0\.1:1\b/);
});
