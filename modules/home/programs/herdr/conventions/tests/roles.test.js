// herdr/roles/*.md against model.json's roles (copied in roles.json): a role's frontmatter
// sets what the model says, and every actor's role is named by roles.js.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CONV_JUDGE_ROLE, CONV_ROLES } from "../roles.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rolesDir = path.resolve(here, "../../roles");
const model = JSON.parse(fs.readFileSync(path.resolve(here, "../roles.json"), "utf8"));
const modelRoles = Object.keys(model).filter((k) => !k.startsWith("_"));

// The repo orchestrators' stopgap roles (E5), not in the model: E25 removes them.
const STOPGAP = ["project-orchestrator", "worktree-orchestrator"];
// Model roles without a file yet, and the step that writes it.
const LATER = {};

// The frontmatter's own fields, as Pi's roles extension reads them (comments left out).
function frontmatter(file) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(fs.readFileSync(file, "utf8"));
  assert.ok(m, `${file}: no frontmatter`);
  const fields = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([A-Za-z]+):\s*(.*?)\s*$/.exec(line);
    if (kv) fields[kv[1]] = kv[2];
  }
  return fields;
}

const files = fs.readdirSync(rolesDir).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3));

test("roles.js names the model's roles, the judge's being the dispatcher's", () => {
  assert.deepEqual(Object.values(CONV_ROLES).sort(), [...modelRoles].sort());
  assert.equal(CONV_JUDGE_ROLE, "dispatcher");
});

test("each role file is a model role, or a stopgap E25 removes", () => {
  for (const name of files) assert.ok(modelRoles.includes(name) || STOPGAP.includes(name), `herdr/roles/${name}.md is neither in model.json's roles nor a known stopgap`);
});

test("each model role has its file, or the step that writes it", () => {
  for (const name of modelRoles) assert.ok(files.includes(name) || LATER[name], `no herdr/roles/${name}.md`);
  for (const name of Object.keys(LATER)) assert.ok(!files.includes(name), `herdr/roles/${name}.md exists: drop it from LATER`);
});

test("a role's frontmatter sets the model's model, effort, advisor and compaction", () => {
  const compared = [];
  for (const name of files.filter((f) => modelRoles.includes(f))) {
    const fm = frontmatter(path.join(rolesDir, `${name}.md`));
    const want = model[name];
    assert.equal(fm.model, want.model, `${name}: model`);
    assert.equal(fm.effort, want.effort, `${name}: effort`);
    assert.equal(fm.compactAt, want.compactAt, `${name}: compactAt`);
    // null: the advisor stays on, called on the triggers the role's text gives; the extension
    // would take any value as the advisor's model.
    assert.equal(fm.advisor, want.advisor ?? undefined, `${name}: advisor`);
    compared.push(name);
  }
  assert.deepEqual(compared.sort(), ["dispatcher", "thread", "worker"]);
});

// thread.md only names registry commands that exist (herdr-kanban's USAGE), or says they don't yet.
const LATER_COMMANDS = {};
const usage = () => /const USAGE = `([\s\S]*?)`;/.exec(fs.readFileSync(path.resolve(here, "../../kanban/src/cli.ts"), "utf8"))[1];
const commands = () => new Set([...usage().matchAll(/^ {2}herdr-kanban (\S+)/gm)].map((m) => m[1]));
const named = (text) => new Set([...text.matchAll(/herdr-kanban (\w[\w-]*)/g)].map((m) => m[1]));

test("the thread's text names only registry commands that exist, or says which come later", () => {
  const text = fs.readFileSync(path.join(rolesDir, "thread.md"), "utf8");
  const exists = commands();
  const named_ = named(text);
  for (const cmd of ["status", "review", "claim", "release", "propose"]) assert.ok(named_.has(cmd), `thread.md doesn't name ${cmd}`);
  for (const cmd of named_) assert.ok(exists.has(cmd), `thread.md names herdr-kanban ${cmd}, which herdr-kanban doesn't have`);
  for (const [cmd, step] of Object.entries(LATER_COMMANDS)) {
    assert.ok(!exists.has(cmd), `herdr-kanban has ${cmd} now: drop it from LATER_COMMANDS and name it in thread.md`);
    assert.match(text, new RegExp(`\`${cmd}\` command doesn't exist yet \\(it comes with step ${step}\\)`));
  }
});

test("the thread's text gives the advisor's triggers and the worker rule", () => {
  const text = fs.readFileSync(path.join(rolesDir, "thread.md"), "utf8");
  for (const words of [/before you pick an approach/i, /before .*review/i, /stuck/i, /never for a step the last tool result/i, /n × C ≥ 1,000,000/, /at most 2 workers/i])
    assert.match(text, words);
});

// E18: the dispatcher creates threads with the registry's CLI, reads it, and edits nothing (A2).
test("the dispatcher's text: the registry commands it uses exist; no edit nor write", () => {
  const file = path.join(rolesDir, "dispatcher.md");
  const text = fs.readFileSync(file, "utf8");
  const exists = commands();
  const used = named(text);
  for (const cmd of ["ls", "add", "set", "proposals", "proposal"]) assert.ok(used.has(cmd), `dispatcher.md doesn't name ${cmd}`);
  for (const cmd of used) assert.ok(exists.has(cmd), `dispatcher.md names herdr-kanban ${cmd}, which herdr-kanban doesn't have`);
  assert.match(text, /herdr-kanban add "<title>" --thread --todo/);
  assert.equal(frontmatter(file).tools, "[bash, codemode, ask_user_question]");
  assert.match(text, /\{"accept",\s+"reason"\}/);
});
