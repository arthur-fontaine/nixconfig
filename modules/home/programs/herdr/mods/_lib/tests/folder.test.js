import assert from "node:assert/strict";
import { test } from "node:test";
import { folderLabels, folderRepoRoot, folderOf } from "../folder.js";

const labels = (paths) => paths.map((p) => folderLabels(paths).get(p));

test("folder: one monorepo reads monorepo", () =>
  assert.deepEqual(labels(["/c/gitlab.com/kraaft/monorepo"]), ["monorepo"]));
test("folder: two monorepos take their parent folder", () =>
  assert.deepEqual(labels(["/c/kraaft/monorepo", "/c/ddd-ts/monorepo", "/c/nixconfig"]), ["kraaft/monorepo", "ddd-ts/monorepo", "nixconfig"]));
test("folder: it goes up as long as they collide, and only those that do", () =>
  assert.deepEqual(labels(["/a/x/monorepo", "/b/x/monorepo", "/c/monorepo"]), ["a/x/monorepo", "b/x/monorepo", "c/monorepo"]));
test("folder: the same folder twice is one folder, one label", () =>
  assert.deepEqual(labels(["/c/kraaft/monorepo", "/c/kraaft/monorepo/", "/c/ddd-ts/monorepo"]), ["kraaft/monorepo", "kraaft/monorepo", "ddd-ts/monorepo"]));
test("folder: the root is /, and a folder whose path ends first keeps its whole path", () => {
  assert.deepEqual(labels(["/"]), ["/"]);
  assert.deepEqual(labels(["/", "/x"]), ["/", "x"]);
  assert.deepEqual(labels(["/m", "/a/m"]), ["m", "a/m"]);
  assert.deepEqual(labels(["/x/m", "/y/x/m"]), ["x/m", "y/x/m"]);
});
test("folder: worktrees of one repo, as raw folders, read as their own folder", () =>
  assert.deepEqual(labels(["/c/monorepo/master", "/c/monorepo/feat", "/c/nixconfig/main", "/c/server-nixconfig/main"]),
    ["master", "feat", "nixconfig/main", "server-nixconfig/main"]));
test("folder: never an abbreviation, whatever the length", () =>
  assert.deepEqual(labels(["/c/learn-inference-and-llm-old"]), ["learn-inference-and-llm-old"]));
test("folder: a repo's folder from its common git dir, bare or not", () => {
  assert.equal(folderRepoRoot("/c/monorepo/.bare"), "/c/monorepo");
  assert.equal(folderRepoRoot("/c/nixconfig/.git/"), "/c/nixconfig");
  assert.equal(folderRepoRoot("/c/pnpm.git"), "/c/pnpm");
  assert.equal(folderRepoRoot("/c/plain-bare"), "/c/plain-bare");
});
test("folder: worktrees of one repo are labelled by the repo, as one folder", () => {
  const a = folderOf({ cwd: "/c/kraaft/monorepo/master", common: "/c/kraaft/monorepo/.bare" });
  const b = folderOf({ cwd: "/c/kraaft/monorepo/feat/x", common: "/c/kraaft/monorepo/.bare" });
  const c = folderOf({ cwd: "/c/ddd-ts/monorepo/main/src", common: "/c/ddd-ts/monorepo/.git" });
  const m = folderLabels([a, b]);
  assert.deepEqual([m.get(a), m.get(b)], ["monorepo", "monorepo"]);
  const n = folderLabels([a, b, c]);
  assert.deepEqual([n.get(a), n.get(b), n.get(c)], ["kraaft/monorepo", "kraaft/monorepo", "ddd-ts/monorepo"]);
});
test("folder: outside git a session is labelled by its own folder", () =>
  assert.equal(folderOf({ cwd: "/tmp/scratch/", common: null }), "/tmp/scratch"));
