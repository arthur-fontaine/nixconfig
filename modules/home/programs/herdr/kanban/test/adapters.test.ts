import assert from "node:assert/strict";
import { test } from "node:test";
import { parseVmStat } from "../src/system.ts";
import { distinct, projectOf, repoName, repoPath } from "../src/projects.ts";

test("free RAM from vm_stat counts free, inactive, speculative and purgeable pages", () => {
  const text = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    65536.
Pages active:                                 421326.
Pages inactive:                               131072.
Pages speculative:                                 0.
Pages purgeable:                               65536.
`;
  assert.equal(parseVmStat(text), 4);
  assert.equal(parseVmStat("nonsense"), null);
});

test("projects are named as nix-sidebar names them", () => {
  assert.equal(repoName("/c/github.com/me/nixconfig/.bare"), "nixconfig");
  assert.equal(repoName("/c/app/.git"), "app");
  assert.equal(repoName("/srv/app.git"), "app");
  assert.deepEqual(repoPath("/c/me/nixconfig/.bare"), ["c", "me", "nixconfig"]);
  assert.deepEqual(projectOf("/c/me/nixconfig/.bare"), { key: '[null,"/c/me/nixconfig/.bare"]', name: "nixconfig", root: "/c/me/nixconfig" });
  const names = distinct([projectOf("/a/application/monorepo/.bare"), projectOf("/a/ddd-ts/monorepo/.git"), projectOf("/a/x/.git")]).map((p) => p.name);
  assert.deepEqual(names, ["application/monorepo", "ddd-ts/monorepo", "x"]);
});
