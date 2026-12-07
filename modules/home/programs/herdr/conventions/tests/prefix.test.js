// A bundle puts a convention in the mod's own scope: every top-level name, exported or not,
// carries the conv/CONV_ prefix, so it can't collide with a mod's.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { topLevelNames } from "../../scripts/check-mods.mjs";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("every top-level name of a convention is conv- or CONV_-prefixed", () => {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
  assert.ok(files.length >= 2, files.join(" "));
  for (const f of files) {
    const names = topLevelNames(fs.readFileSync(path.join(dir, f), "utf8"));
    assert.ok(names.length > 0, f);
    for (const { name, line } of names) assert.match(name, /^(conv[A-Z]|CONV_)/, `${f}:${line}: ${name}`);
  }
});
