import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

// In a process of its own: an unhandled EPIPE kills the process after run() has resolved.
test("run survives a child that exits or is killed before reading its input", () => {
  const runTs = new URL("../src/run.ts", import.meta.url).href;
  const script = `
    const { run } = await import(${JSON.stringify(runTs)});
    const big = "x".repeat(1 << 20);
    for (let i = 0; i < 50; i++) await run("true", [], { input: big });
    const killed = await run("sleep", ["5"], { timeout: 200, input: big });
    await new Promise((r) => setTimeout(r, 300));
    // A string: console.log colors a number when colors are forced (FORCE_COLOR in nix's build).
    console.log(String(killed.code));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 30_000 });
  assert.equal(out.trim(), "127");
});
