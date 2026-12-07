// check-deps' work (see check-deps). Rules exported for its tests.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PI = "modules/home/programs/pi";
const HERDR = "modules/home/programs/herdr";
const JS = /\.(m?js|ts)$/;

// A line without its comment: JS/TS `//` and block-comment lines, nix `#`. A `//` inside a
// string (a URL) stays, since it never follows a space.
export function codeOf(file, line) {
  if (file.endsWith(".nix")) return /^\s*#/.test(line) ? "" : line.replace(/\s#\s.*$/, "");
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return "";
  return line.replace(/(^|\s)\/\/(\s.*)?$/, "");
}

const isTest = (f) => /\/tests?\//.test(f);
// The mod a mods/ file belongs to, and the mods that bundle a _lib file (mods.nix's shared).
const modOf = (f) => /\/mods\/([^/]+)\//.exec(f)?.[1];

// Each rule: which files, and a line's problem (a string) or null. retiredBy: the steps an
// exception may cite (dependencyRules), besides "permanent".
export const RULES = [
  {
    id: "R1", retiredBy: ["E34"],
    text: "a generic Pi extension calls neither hc nor herdr-app, nor reads HC_TERMINAL_ID",
    files: (f) => f.startsWith(`${PI}/extensions/`) && JS.test(f) && !isTest(f),
    hit: (l) => /HC_TERMINAL_ID|\(\s*["'\`](hc|herdr-app)["'\` ]/.test(l),
  },
  {
    id: "R2", retiredBy: ["E34", "E25", "E41"],
    text: "the pi module names no piece of Herdr or hc",
    files: (f) => f.startsWith(`${PI}/`) && /^[^/]+\.nix$/.test(f.slice(PI.length + 1)),
    hit: (l) => /herdr|\bhc\b|hc-inbox|HC_TERMINAL_ID/i.test(l),
  },
  {
    id: "R3", retiredBy: ["E29", "E24"],
    text: "a mod joins only _lib or conventions: no ../<other mod>/ in mods.nix",
    files: (f) => f === `${HERDR}/mods.nix`,
    hit: (l) => /"\.\.\/(?!_lib\/)[^"]*"/.test(l),
  },
  {
    id: "R4", retiredBy: [],
    text: "conventions/*.js import nothing",
    files: (f) => f.startsWith(`${HERDR}/conventions/`) && JS.test(f) && !isTest(f),
    hit: (l) => /^\s*import\b|\bimport\s*\(|\brequire\s*\(/.test(l),
  },
  {
    // E24 too: it removes nix-sidebar and nix-kanban, and with them two of these keys.
    id: "R5", retiredBy: ["E30", "E39", "E24"],
    text: "a setShared key starts with the name of the mod that writes it",
    files: (f) => f.startsWith(`${HERDR}/mods/`) && JS.test(f) && !isTest(f),
    hit: (l, f, ctx) => {
      // The literal key's first part; a key built at run time (`${…}` first) can't be read.
      const literal = /setShared\(\s*["'\`]([^"'\`]*)/.exec(l)?.[1];
      if (literal === undefined || literal.startsWith("${")) return false;
      const key = literal.includes(".") ? literal.slice(0, literal.indexOf(".")) : null;
      const mod = modOf(f);
      // A _lib file is written by every mod that bundles it.
      const writers = mod === "_lib" ? ctx.bundlers(path.basename(f)) : [mod];
      return writers.length === 0 || writers.some((w) => w !== key);
    },
  },
  {
    id: "R6", retiredBy: ["E36"],
    text: "a Pi extension imports only its own folder or pi/extensions/_shared",
    // What Pi loads; a test may reach into another extension to compare with it.
    files: (f) => f.startsWith(`${PI}/extensions/`) && JS.test(f) && !isTest(f),
    hit: (l, f) => {
      const spec = /^\s*(?:import|export)\b[^"'\`]*?from\s+["'](\.\.?\/[^"']+)["']/.exec(l)?.[1] ?? /\bimport\s*\(\s*["'](\.\.?\/[^"']+)["']/.exec(l)?.[1];
      if (!spec) return false;
      const ext = f.slice(0, f.indexOf("/", `${PI}/extensions/`.length));
      const to = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec));
      return !to.startsWith(`${ext}/`) && !to.startsWith(`${PI}/extensions/_shared/`);
    },
  },
  {
    id: "R7", retiredBy: ["E41"],
    text: "herdr/ writes nothing under ~/.pi/agent (it only reads it)",
    files: (f) => f.startsWith(`${HERDR}/`) && (JS.test(f) || f.endsWith(".nix") || f.startsWith(`${HERDR}/scripts/`)) && !isTest(f),
    // A write on the same line as the path: a call, a shell command, a redirection, or a nix link.
    hit: (l) => /\.pi\/agent/.test(l) && /\b(write\w*|append\w*|mkdir\w*|rename\w*|unlink\w*|rm\w*|cp\w*|copyFile\w*)\s*\(|\b(rm|cp|mv|ln|mkdir|tee)\s|[^=>]>\s*["'$\/~]|\.(source|text)\s*=/.test(l),
  },
  {
    id: "R8", retiredBy: ["E37"],
    text: "no Pi extension loads pi-intercom",
    files: (f) => f.startsWith(`${PI}/`) && (JS.test(f) || f.endsWith(".nix")) && !isTest(f),
    hit: (l) => /pi-intercom/.test(l),
  },
  {
    id: "R11", retiredBy: ["E6", "E19"],
    text: "the registry never wakes a long-context LLM: no hc send nor herdr-app send to an agent, and only judge.ts calls a model (pi --print)",
    files: (f) => (f.startsWith(`${HERDR}/kanban/src/`) || f.startsWith(`${HERDR}/threads/src/`)) && JS.test(f),
    hit: (l) => /["'\`]send["'\`]|\b(hc|herdr-app) send\b|["'\`](--print|-p)["'\`]/.test(l),
  },
];

// check-deps.allow: "rule | file | text the line contains | step or permanent | why".
export function parseAllow(text) {
  return text.split("\n").map((raw, i) => ({ raw, n: i + 1 })).filter(({ raw }) => raw.trim() && !raw.trim().startsWith("#")).map(({ raw, n }) => {
    const [rule, file, fragment, step, why] = raw.split(" | ").map((s) => s.trim());
    return { rule, file, fragment, step, why, n, raw };
  });
}

// Hits against the list. -> { errors: [string], hits: number }
export function judge(hits, allow, rules = RULES) {
  const errors = [];
  for (const a of allow) {
    const rule = rules.find((r) => r.id === a.rule);
    if (!rule || !a.file || !a.fragment || !a.step || !a.why) errors.push(`check-deps.allow:${a.n}: want "rule | file | text | step | why"`);
    else if (a.step !== "permanent" && !rule.retiredBy.includes(a.step)) errors.push(`check-deps.allow:${a.n}: ${a.step} isn't a step that retires ${a.rule} (${rule.retiredBy.join(", ") || "none"}), nor "permanent"`);
  }
  const used = new Set();
  for (const h of hits) {
    const a = allow.find((a) => a.rule === h.rule && a.file === h.file && h.line.includes(a.fragment));
    if (a) used.add(a);
    else errors.push(`${h.rule} ${h.file}:${h.n}: ${h.line.trim()}\n    (${rules.find((r) => r.id === h.rule).text})`);
  }
  for (const a of allow) if (!used.has(a)) errors.push(`check-deps.allow:${a.n}: no longer needed, remove it: ${a.raw.trim()}`);
  return errors;
}

export function scan(root, files, ctx, rules = RULES) {
  const hits = [];
  for (const rule of rules) for (const f of files.filter(rule.files)) {
    const lines = fs.readFileSync(path.join(root, f), "utf8").split("\n");
    lines.forEach((line, i) => {
      const code = codeOf(f, line);
      if (code.trim() && rule.hit(code, f, ctx)) hits.push({ rule: rule.id, file: f, n: i + 1, line });
    });
  }
  return hits;
}

function main() {
  const root = execFileSync("git", ["-C", here, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  // Tracked and new files, not ignored ones (node_modules).
  const files = execFileSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" }).split("\n").filter((f) => f && fs.existsSync(path.join(root, f)));
  const mods = JSON.parse(execFileSync("nix", ["eval", "--json", "--file", path.join(root, HERDR, "mods.nix")], { encoding: "utf8" }));
  const ctx = { bundlers: (lib) => Object.entries(mods).filter(([, s]) => (s.shared ?? []).includes(lib)).map(([m]) => m) };
  const hits = scan(root, files, ctx);
  const allow = parseAllow(fs.readFileSync(path.join(here, "check-deps.allow"), "utf8"));
  const errors = judge(hits, allow);
  for (const r of RULES) console.log(`${r.id}: ${hits.filter((h) => h.rule === r.id).length} known exception(s)`);
  if (errors.length) { console.log(`\n${errors.join("\n")}\n\ncheck-deps: ${errors.length} problem(s)`); return 1; }
  console.log("check-deps: ok");
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) process.exit(main());
