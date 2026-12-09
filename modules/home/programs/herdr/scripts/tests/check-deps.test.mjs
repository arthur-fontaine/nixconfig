import assert from "node:assert/strict";
import test from "node:test";
import { RULES, codeOf, judge, parseAllow } from "../check-deps.mjs";

const PI = "modules/home/programs/pi", HERDR = "modules/home/programs/herdr";
const rule = (id) => RULES.find((r) => r.id === id);
const hits = (id, file, line, ctx = { bundlers: () => [] }) => rule(id).files(file) && Boolean(rule(id).hit(codeOf(file, line), file, ctx));

test("comments are left out", () => {
  assert.equal(codeOf("a.ts", "  // execFile(\"hc\")"), "");
  assert.equal(codeOf("a.ts", " * HC_TERMINAL_ID"), "");
  assert.equal(codeOf("a.ts", "x(); // hc send"), "x();");
  assert.equal(codeOf("a.ts", 'fetch("https://x")'), 'fetch("https://x")');
  assert.equal(codeOf("a.nix", "  # herdr"), "");
});

test("R1: calling hc or herdr-app, or reading HC_TERMINAL_ID, in a Pi extension", () => {
  const f = `${PI}/extensions/x/index.ts`;
  assert.ok(hits("R1", f, 'execFile("hc", ["ls"])'));
  assert.ok(hits("R1", f, "spawn('herdr-app', [])"));
  assert.ok(hits("R1", f, "const t = process.env.HC_TERMINAL_ID;"));
  assert.ok(!hits("R1", f, '["hc", "--skill"],'), "naming hc in a table isn't calling it");
  assert.ok(!hits("R1", `${PI}/extensions/x/tests/a.test.ts`, 'execFile("hc")'));
});

test("R3: a mod joining another mod's file", () => {
  assert.ok(hits("R3", `${HERDR}/mods.nix`, 'modules = [ "../my-session-info/model.js" ];'));
  assert.ok(!hits("R3", `${HERDR}/mods.nix`, 'modules = [ "model.js" ]; conventions = [ "roles.js" ];'));
});

test("R4: a convention that imports", () => {
  assert.ok(hits("R4", `${HERDR}/conventions/roles.js`, 'import fs from "node:fs";'));
  assert.ok(hits("R4", `${HERDR}/conventions/roles.js`, 'const x = await import("./x.js");'));
  assert.ok(!hits("R4", `${HERDR}/conventions/tests/roles.test.js`, 'import fs from "node:fs";'));
  assert.ok(!hits("R4", `${HERDR}/conventions/roles.js`, "export const CONV_ROLES = {};"));
});

test("R5: a shared key under another name than its writer's", () => {
  const f = `${HERDR}/mods/my-status/main.js`;
  assert.ok(hits("R5", f, 'setShared("nix.jumpBack", 1);'));
  assert.ok(!hits("R5", f, 'setShared("my-status.jumpBack", 1);'));
  assert.ok(!hits("R5", f, "setShared(key, 1);"), "a computed key can't be read");
  assert.ok(hits("R5", f, 'setShared("foo", 1);'), "a key without the mod's name");
  assert.ok(!hits("R5", f, "setShared(`my-status.${x}`, 1);"));
  const lib = `${HERDR}/mods/_lib/editor.js`;
  assert.ok(hits("R5", lib, 'h.setShared("my-editor.goto", {});', { bundlers: () => ["my-files", "my-diff"] }));
  assert.ok(!hits("R5", lib, 'h.setShared("my-files.x", {});', { bundlers: () => ["my-files"] }));
});

test("R6: an import out of the extension's folder, but _shared", () => {
  const f = `${PI}/extensions/browser/index.ts`;
  assert.ok(hits("R6", f, 'import { x } from "../remote-control/api.ts";'));
  assert.ok(!hits("R6", f, 'import { x } from "./kitty.ts";'));
  assert.ok(!hits("R6", f, 'import { x } from "../_shared/ansi.ts";'));
  assert.ok(!hits("R6", `${PI}/extensions/browser/lib/a.ts`, 'import { x } from "../index.ts";'));
});

test("R7: herdr writing under ~/.pi/agent, not reading it", () => {
  const f = `${HERDR}/mods/my-session-info/main.js`;
  assert.ok(hits("R7", f, 'await writeFile(`${home()}/.pi/agent/x.json`, s);'));
  assert.ok(hits("R7", `${HERDR}/default.nix`, 'home.file.".pi/agent/x".source = ./x;'));
  assert.ok(!hits("R7", f, 'await readFile(`${home()}/.pi/agent/claude-usage.json`, "utf8")'));
  assert.ok(!hits("R7", f, 'const o = { root: path.join(HOME, ".pi/agent/sessions"), writeTargets: null };'));
});

test("R11: the registry sending to an agent", () => {
  const f = `${HERDR}/threads/src/herdr.ts`;
  assert.ok(hits("R11", f, 'run("hc", ["send", terminal, text]);'));
  assert.ok(hits("R11", `${HERDR}/threads/src/x.ts`, 'exec(`hc send ${t} hi`);'));
  assert.ok(!hits("R11", f, 'run("hc", ["ls", "--json"]);'));
});

test("R11: a model call from the registry (pi --print), not a thread's argv nor a comment", () => {
  const f = `${HERDR}/threads/src/kanban.ts`;
  assert.ok(hits("R11", f, 'run("pi", ["--print", prompt]);'));
  assert.ok(hits("R11", f, 'const argv = [...pi, "-p", "--role", "x"];'));
  assert.ok(!hits("R11", f, 'export const threadArgv = (slug, brief, pi = ["pi"]) => [...pi, "--name", slug, "--role", "thread", brief];'));
  assert.ok(!hits("R11", f, "// Always closed: `pi --print` waits for piped input while its stdin is open."));
});

test("the list: a hit outside it, a stale line, and a step that doesn't retire the rule", () => {
  const allow = parseAllow([
    "# comment",
    "R3 | m.nix | ../a/x.js | E29 | moves",
    "R3 | m.nix | ../b/y.js | E29 | gone already",
    "R3 | m.nix | ../c/z.js | E12 | wrong step",
  ].join("\n"));
  const errors = judge([
    { rule: "R3", file: "m.nix", n: 1, line: '"../a/x.js"' },
    { rule: "R3", file: "m.nix", n: 2, line: '"../d/w.js"' },
    { rule: "R3", file: "m.nix", n: 3, line: '"../c/z.js"' },
  ], allow);
  assert.ok(errors.some((e) => /^R3 m\.nix:2: "\.\.\/d\/w\.js"/.test(e)), errors.join("\n"));
  assert.ok(errors.some((e) => /check-deps\.allow:3: no longer needed/.test(e)), errors.join("\n"));
  assert.ok(errors.some((e) => /check-deps\.allow:4: E12 isn't a step that retires R3/.test(e)), errors.join("\n"));
  assert.equal(errors.length, 3, errors.join("\n"));
});
