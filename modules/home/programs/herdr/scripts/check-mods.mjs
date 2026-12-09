// check-mods' work (see check-mods). The static half is exported for its tests.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const herdr = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundleSh = path.join(herdr, "scripts/bundle.sh");

// The files mods.nix joins into a mod, in bundle order, as [kind, absolute path].
export function partsOf(root, mod, spec) {
  if (!spec || Object.keys(spec).length === 0) return [];
  return [
    ...(spec.conventions ?? []).map((f) => ["convention", path.join(root, "conventions", f)]),
    ...(spec.shared ?? []).map((f) => ["shared", path.join(root, "mods/_lib", f)]),
    ...(spec.modules ?? []).map((f) => ["module", path.resolve(root, "mods", mod, f)]),
    ["main", path.join(root, "mods", mod, "main.js")],
  ];
}

const RELATIVE_IMPORT = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?["'](\.\.?\/[^"']+)["']/gm;
export const relativeImports = (text) => [...text.matchAll(RELATIVE_IMPORT)].map((m) => m[1]);

// Names a script declares at its top level (column 0): imports, functions, classes, and the
// names a const/let/var line binds, plain (`A = 1, B = 2`) or destructured (`{ a, b: c } =`).
export function topLevelNames(text) {
  const out = [];
  text.split("\n").forEach((line, i) => {
    const at = (name) => out.push({ name, line: i + 1 });
    let m;
    if ((m = /^import\s+(.*?)\s+from\s+["']/.exec(line))) {
      for (const part of m[1].replace(/[{}]/g, ",").split(",")) {
        const n = part.trim().split(/\s+as\s+/).pop().replace(/^\*\s*/, "").trim();
        if (/^[A-Za-z_$][\w$]*$/.test(n)) at(n);
      }
    } else if ((m = /^(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(line))) at(m[1]);
    else if ((m = /^(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line))) at(m[1]);
    else if ((m = /^(?:export\s+)?(?:const|let|var)\s+(.*)$/.exec(line))) {
      let depth = 0, piece = "";
      const pieces = [];
      for (const ch of m[1]) {
        if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) depth--;
        if (ch === "," && depth === 0) { pieces.push(piece); piece = ""; } else piece += ch;
        if (depth < 0 || (ch === ";" && depth === 0)) break;
      }
      pieces.push(piece);
      for (const p of pieces) {
        const d = /^\s*[{[]([^=]*)[}\]]\s*=/.exec(p);
        if (d) for (const x of d[1].split(",")) { const n = x.split(":").pop().trim().replace(/^\.\.\./, ""); if (/^[A-Za-z_$][\w$]*$/.test(n)) at(n); }
        else if ((m = /^\s*([A-Za-z_$][\w$]*)\s*(=|;|$)/.exec(p))) at(m[1]);
      }
    }
  });
  return out;
}

// What a bundle can break that `herdr-app check` may not say plainly. parts: [[kind, file,
// its bundled text]]; spec {} (not bundled) gives one main part. -> [problem, ...]
export function staticProblems(root, mod, parts) {
  const problems = [];
  const rel = (f) => path.relative(root, f);
  const joined = new Set(parts.map(([, f]) => f));
  for (const [kind, file] of parts) {
    const own = fs.readFileSync(file, "utf8");
    for (const spec of relativeImports(own)) {
      const target = path.resolve(path.dirname(file), spec);
      // A shared file may import a convention the mod joins (bundle.sh drops that import).
      if (kind === "shared" && /^\.\.\/\.\.\/conventions\//.test(spec)) {
        if (!joined.has(target)) problems.push(`${rel(file)} imports ${spec}, which mods.nix doesn't join into ${mod}`);
      } else if (kind === "shared" || kind === "convention") problems.push(`${rel(file)} imports ${spec}: a ${kind} file keeps its imports, so it can't have relative ones`);
      else if (!joined.has(target)) problems.push(`${rel(file)} imports ${spec}, which mods.nix doesn't join into ${mod}`);
    }
  }
  const text = parts.map(([, , t]) => t).join("");
  // A bundle line back to its file and line there (bundle.sh only drops lines and a leading
  // `export `, so the first source line ending with the same text is the one).
  const where = [];
  for (const [, file, t] of parts) {
    const src = fs.readFileSync(file, "utf8").split("\n");
    for (const line of t.split("\n").slice(0, -1)) {
      const i = src.findIndex((s) => s === line || s === `export ${line}`);
      where.push(i < 0 ? rel(file) : `${rel(file)}:${i + 1}`);
    }
  }
  const at = (n) => where[n - 1] ?? `bundle line ${n}`;
  text.split("\n").forEach((line, i) => {
    if (/(^|\s)from\s+["']\.\.?\//.test(line) || /^\s*import\s+["']\.\.?\//.test(line))
      problems.push(`a relative import is left in the bundle (${at(i + 1)}): ${line.trim()}`);
  });
  const seen = new Map();
  for (const { name, line } of topLevelNames(text)) {
    if (seen.has(name)) problems.push(`${name} is declared twice at the top level: ${at(seen.get(name))} and ${at(line)}`);
    else seen.set(name, line);
  }
  return problems;
}

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20 });

function main(only) {
  const mods = JSON.parse(sh("nix", ["eval", "--json", "--file", path.join(herdr, "mods.nix")]));
  const names = only.length ? only : Object.keys(mods);
  const unknown = names.filter((n) => !(n in mods));
  if (unknown.length) { console.error(`not in mods.nix: ${unknown.join(" ")}`); return 1; }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "check-mods-"));
  let failed = 0;
  try {
    for (const mod of names) {
      const spec = mods[mod];
      const dir = path.join(home, "mods", mod);
      fs.mkdirSync(dir, { recursive: true });
      const parts = partsOf(herdr, mod, spec);
      let problems;
      if (parts.length) {
        const bundled = parts.map(([kind, f]) => [kind, f, sh("bash", [bundleSh, `${kind}=${f}`])]);
        problems = staticProblems(herdr, mod, bundled);
        fs.writeFileSync(path.join(dir, "main.js"), sh("bash", [bundleSh, "mod", mod, JSON.stringify(spec)]));
      } else {
        const main = path.join(herdr, "mods", mod, "main.js");
        problems = staticProblems(herdr, mod, [["main", main, fs.readFileSync(main, "utf8")]]);
        fs.copyFileSync(main, path.join(dir, "main.js"));
      }
      fs.copyFileSync(path.join(herdr, "mods", mod, "mod.json"), path.join(dir, "mod.json"));
      const icons = path.join(herdr, "mods", mod, "icons");
      if (fs.existsSync(icons)) fs.cpSync(icons, path.join(dir, "icons"), { recursive: true });
      const check = spawnSync("herdr-app", ["check", dir], { encoding: "utf8", env: { ...process.env, HERDR_APP_HOME: home } });
      if (check.status !== 0) problems.push(`herdr-app check: ${(check.stdout + check.stderr).trim() || `exit ${check.status}`}`);
      if (problems.length) { failed++; console.log(`✗ ${mod}`); for (const p of problems) console.log(`    ${p}`); }
      else console.log(`✓ ${mod}`);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} of ${names.length} mods failed` : `all ${names.length} mods passed`);
  return failed ? 1 : 0;
}

// Real paths: /tmp is a link to /private/tmp on macOS.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) process.exit(main(process.argv.slice(2)));
