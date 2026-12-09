import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { partsOf, relativeImports, staticProblems, topLevelNames } from "../check-mods.mjs";

const bundleSh = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bundle.sh");

test("top-level names: imports, functions, classes, and what a declaration line binds", () => {
  const text = [
    'import { a, b as c } from "herdr";',
    'import * as ns from "fs/promises";',
    "export function f() {}",
    "async function g() {",
    "  const inner = 1;",
    "}",
    "class K {}",
    "const X = 7, Y = [1, 2], Z = f(1, 2);",
    "let { p, q: r } = o;",
    "var v;",
  ].join("\n");
  assert.deepEqual(topLevelNames(text).map((n) => n.name), ["a", "c", "ns", "f", "g", "K", "X", "Y", "Z", "p", "r", "v"]);
});

test("relative imports, multi-line ones included", () => {
  assert.deepEqual(relativeImports('import { x } from "../_lib/a.js";\nimport {\n  y,\n} from "./m.js";\nimport { z } from "herdr";'), ["../_lib/a.js", "./m.js"]);
});

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-mods-test-"));
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  return root;
}
// The bundled text of each part, as bundle.sh makes it, near enough for these cases.
const bundled = (root, mod, spec) => partsOf(root, mod, spec).map(([k, f]) => {
  let t = fs.readFileSync(f, "utf8");
  if (k !== "main") t = t.replace(/^export /gm, "");
  if (k !== "shared") t = t.split("\n").filter((l) => !/^import .* from "\.\.?\//.test(l)).join("\n");
  return [k, f, t];
});

test("a clean mod has no problem", (t) => {
  const root = fixture({ "mods/_lib/a.js": "export const a = 1;\n", "mods/m/main.js": 'import { a } from "../_lib/a.js";\nconst b = a;\n' });
  t.after(() => fs.rmSync(root, { recursive: true }));
  assert.deepEqual(staticProblems(root, "m", bundled(root, "m", { shared: ["a.js"] })), []);
});

test("an import mods.nix doesn't join, a name declared twice, a multi-line import left behind", (t) => {
  const root = fixture({
    "mods/_lib/a.js": "export const a = 1;\nexport function dup() {}\n",
    "mods/_lib/b.js": "export const b = 2;\n",
    "mods/m/main.js": 'import { a } from "../_lib/a.js";\nimport { b } from "../_lib/b.js";\nimport {\n  c,\n} from "./c.js";\nfunction dup() {}\n',
  });
  t.after(() => fs.rmSync(root, { recursive: true }));
  const p = staticProblems(root, "m", bundled(root, "m", { shared: ["a.js"] }));
  assert.ok(p.some((x) => /imports \.\.\/_lib\/b\.js, which mods\.nix doesn't join/.test(x)), p.join("\n"));
  assert.ok(p.some((x) => /imports \.\/c\.js, which mods\.nix doesn't join/.test(x)), p.join("\n"));
  assert.ok(p.some((x) => /^dup is declared twice at the top level: mods\/_lib\/a\.js:2 and mods\/m\/main\.js:6$/.test(x)), p.join("\n"));
  assert.ok(p.some((x) => /a relative import is left in the bundle \(mods\/m\/main\.js:5\)/.test(x)), p.join("\n"));
});

test("a shared file can't import, and an unbundled mod can't either", (t) => {
  const root = fixture({ "mods/_lib/a.js": 'import { b } from "./b.js";\nexport const a = b;\n', "mods/_lib/b.js": "export const b = 1;\n", "mods/m/main.js": "const x = 1;\n", "mods/n/main.js": 'import { a } from "../_lib/a.js";\n' });
  t.after(() => fs.rmSync(root, { recursive: true }));
  assert.ok(staticProblems(root, "m", bundled(root, "m", { shared: ["a.js", "b.js"] })).some((x) => /a shared file keeps its imports/.test(x)));
  const main = path.join(root, "mods/n/main.js");
  assert.ok(staticProblems(root, "n", [["main", main, fs.readFileSync(main, "utf8")]]).some((x) => /which mods\.nix doesn't join into n/.test(x)));
});

test("a shared file may import a convention its mod joins; bundle.sh drops that import", (t) => {
  const root = fixture({
    "conventions/c.js": "export const CONV_X = 1;\n",
    "mods/_lib/a.js": 'import { CONV_X } from "../../conventions/c.js";\nexport const a = CONV_X;\n',
    "mods/m/main.js": "const x = a;\n",
  });
  t.after(() => fs.rmSync(root, { recursive: true }));
  const bundle = (spec) => partsOf(root, "m", spec).map(([k, f]) => [k, f, execFileSync("bash", [bundleSh, `${k}=${f}`], { encoding: "utf8" })]);
  assert.deepEqual(staticProblems(root, "m", bundle({ conventions: ["c.js"], shared: ["a.js"] })), []);
  assert.ok(staticProblems(root, "m", bundle({ shared: ["a.js"] })).some((x) => /which mods\.nix doesn't join into m/.test(x)));
});

test("bundle.sh joins conventions, then _lib, then modules, then main.js", (t) => {
  const root = fixture({
    "conventions/c.js": "export const CONV_X = 1;\n",
    "mods/_lib/a.js": "export const a = CONV_X;\n",
    "mods/m/model.js": 'import { a } from "../_lib/a.js";\nexport const b = a;\n',
    "mods/m/main.js": 'import { View } from "gpui-kit";\nimport { CONV_X } from "../../conventions/c.js";\nimport { b } from "./model.js";\nconst m = b + CONV_X;\n',
  });
  t.after(() => fs.rmSync(root, { recursive: true }));
  const spec = { conventions: ["c.js"], shared: ["a.js"], modules: ["model.js"] };
  assert.deepEqual(partsOf(root, "m", spec).map(([k, f]) => [k, path.relative(root, f)]),
    [["convention", "conventions/c.js"], ["shared", "mods/_lib/a.js"], ["module", "mods/m/model.js"], ["main", "mods/m/main.js"]]);
  const out = execFileSync("bash", [bundleSh, ...partsOf(root, "m", spec).map(([k, f]) => `${k}=${f}`)], { encoding: "utf8" });
  assert.equal(out, 'const CONV_X = 1;\nconst a = CONV_X;\nconst b = a;\nimport { View } from "gpui-kit";\nconst m = b + CONV_X;\n');
  assert.deepEqual(staticProblems(root, "m", partsOf(root, "m", spec).map(([k, f]) => [k, f, execFileSync("bash", [bundleSh, `${k}=${f}`], { encoding: "utf8" })])), []);
});
