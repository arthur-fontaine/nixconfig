// A Pi session's JSONL as the Info panel reads it: fed in chunks as the file grows,
// turned into the figures the panel shows. Pure, so `node --test` covers it; nix joins it
// into main.js (top-level `export` stripped), hence the `info` prefix on every name.

// Pi's folder for a cwd's sessions: "/Users/a/x" → "--Users-a-x--".
export function infoSessionDir(cwd) {
  return `-${String(cwd).replace(/\/+$/, "").replaceAll("/", "-")}--`;
}

// Pi titles its terminal "π - <session name> - <folder>", or "π - <folder>" before it has one.
export function infoParseTitle(title) {
  const m = /^π - (.*)$/.exec(title ?? "");
  if (!m) return null;
  const parts = m[1].split(" - ");
  return parts.length >= 2 ? { name: parts.slice(0, -1).join(" - "), folder: parts.at(-1) } : { name: null, folder: parts[0] };
}

// UTF-8 bytes of a string, to advance a byte offset by what was read.
export function infoUtf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

export function infoNewSession(file) {
  return {
    file,
    rest: "", // an unfinished last line, completed by the next chunk
    offset: 0, // bytes consumed from the file
    cwd: null,
    name: null,
    model: null,
    thinking: null,
    started: null, // ms
    last: null, // ms of the latest entry
    messages: 0, // user and assistant messages
    prompts: 0, // user messages
    replies: 0, // assistant messages
    lastResult: null, // ms of the latest tool result
    touched: new Set(), // absolute paths an edit, a write or a bash-changes record changed
    unreadable: 0, // nested edits/writes that kept neither arguments nor a readable path
    compactions: 0,
    lastCompaction: null, // ms
    requests: [], // per assistant response: { context, input, cacheRead, cacheWrite, output, afterCompaction }
    totals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    tools: new Map(), // id → tool call (see infoTool)
    order: [], // tool call ids, oldest first
    files: new Map(), // path → { added, removed }
    written: new Map(), // path → content of its last write, for diffing the next one
    pendingCompaction: false,
    changed: new Set(), // ids of the calls whose bash-changes record was counted
    untitled: 0,
    untitledNested: 0, // nested bash calls only bash-titles.json can name // codemode calls without a title of their own (details.title or a late one)
    early: new Map(), // id → a late title fed before its call
    earlyStart: new Map(), // id → a call-start marker fed before its call
  };
}

const ms = (t) => (typeof t === "number" ? t : t ? Date.parse(t) || null : null);

function rel(path, cwd) {
  if (!path || !cwd) return path ?? "";
  const dir = cwd.endsWith("/") ? cwd : `${cwd}/`;
  return path.startsWith(dir) ? path.slice(dir.length) : path;
}

const firstLine = (s) => String(s ?? "").split("\n")[0];

// A bash command as people read it: without the set-up in front of the real program
// (`cd <dir> &&`, `export X=…;`, `X=… ` assignments, `set -e;`), repeatedly; newlines
// count as `;`. When nothing is left, the command as written.
const WORD = `(?:"[^"]*"|'[^']*'|\\$\\([^)]*\\)|[^\\s;&|]+)`;
const SEP = "\\s*(?:&&|;|\\n)\\s*";
const NOISE = [
  new RegExp(`^cd(?:\\s+${WORD})?${SEP}`),
  new RegExp(`^export\\s+[A-Za-z_]\\w*(?:=${WORD})?(?:\\s+[A-Za-z_]\\w*(?:=${WORD})?)*${SEP}`),
  new RegExp(`^set(?:\\s+[^;&\\n]+)?${SEP}`),
  new RegExp(`^[A-Za-z_]\\w*=${WORD}?(?:${SEP}|\\s+)`),
];
const infoProgram = (p) => p.split("/").pop();

export function infoCommand(command) {
  let rest = String(command ?? "").replace(/^\s+/, "");
  for (let changed = true; changed && rest;) {
    changed = false;
    for (const re of NOISE) {
      const m = re.exec(rest);
      if (m && m[0].length < rest.length) { rest = rest.slice(m[0].length).replace(/^\s+/, ""); changed = true; }
    }
  }
  const shown = rest || String(command ?? "");
  // A heredoc or an inline script says what it does in its body, not in its marker:
  // "python3 · import json, re", "bash · git fetch origin".
  const heredoc = /^(\S+)[^\n]*<<-?\s*['"]?(\w+)['"]?[^\n]*\n([\s\S]*)$/.exec(shown);
  if (heredoc) {
    const body = heredoc[3].split("\n").map((l) => l.trim()).find((l) => l && l !== heredoc[2]);
    if (body) return `${infoProgram(heredoc[1])} · ${body}`;
  }
  const inline = /^(\S+)\s+(?:-\w*c\w*|-e)\s+(['"])([\s\S]*?)\2/.exec(shown);
  if (inline) {
    const body = inline[3].split("\n").map((l) => l.trim()).find(Boolean);
    if (body) return `${infoProgram(inline[1])} · ${body}`;
  }
  return firstLine(shown).trim();
}

// Claude Code's tool names and argument shapes (a Claude Code-provider session) as Pi's.
const INFO_CC = { Bash: "bash", Read: "read", Write: "write", Edit: "edit", MultiEdit: "edit", AskUserQuestion: "ask_user_question", WebFetch: "web_fetch", Task: "Agent" };
export function infoCanonical(name, args) {
  const to = INFO_CC[name];
  if (!to) return { name, arguments: args };
  const a = args && typeof args === "object" ? args : {};
  const path = a.file_path ?? a.path;
  if (name === "Edit") return { name: to, arguments: { path, edits: [{ oldText: a.old_string ?? "", newText: a.new_string ?? "" }] } };
  if (name === "MultiEdit") return { name: to, arguments: { path, edits: (a.edits ?? []).map((e) => ({ oldText: e.old_string ?? "", newText: e.new_string ?? "" })) } };
  if (name === "Read" || name === "Write") return { name: to, arguments: { ...a, path } };
  return { name: to, arguments: a };
}

// A tool call as listed: `kind` is the short word, `arg` the one thing that tells calls apart.
export function infoTool(raw, cwd) {
  const call = { ...raw, ...infoCanonical(raw.name, raw.arguments) };
  const a = call.arguments ?? {};
  const base = { id: call.id, name: call.name, path: null };
  switch (call.name) {
    case "bash":
      return { ...base, kind: "bash", arg: infoCommand(a.command), full: String(a.command ?? "") };
    case "read":
    case "edit":
    case "write":
      return { ...base, kind: call.name, arg: rel(a.path, cwd), path: a.path ?? null };
    case "ask_user_question":
      return { ...base, kind: "ask", arg: firstLine(a.questions?.[0]?.question ?? a.question ?? "") };
    case "web_fetch":
      return { ...base, kind: "fetch", arg: String((Array.isArray(a.urls) ? a.urls[0] : a.url) ?? "") };
    case "Agent":
      return { ...base, kind: "agent", arg: firstLine([a.subagent_type, a.description ?? a.prompt].filter(Boolean).join(": ")) };
    case "codemode":
      return { ...base, kind: "code", ...infoScriptCall(String(a.code ?? ""), cwd), full: String(a.code ?? "") };
    // Round 3b: what a search looked for, quoted, and where; not its first string argument.
    case "Grep":
    case "grep":
      if (typeof a.pattern === "string") return { ...base, kind: call.name, arg: `"${firstLine(a.pattern)}"${a.path ? ` in ${rel(a.path, cwd)}` : ""}` };
      break;
    case "Glob":
    case "glob":
      if (typeof a.pattern === "string") return { ...base, kind: call.name, arg: firstLine(a.pattern) };
      break;
  }
  switch (call.name) {
    default:
      return { ...base, kind: call.name, arg: firstLine(Object.values(a).find((v) => typeof v === "string") ?? "") };
  }
}

// ---- codemode: a script is named by the calls it makes --------------------------------

// Kinds with their counts, in order of first use: "edit ×3, bash".
function infoCallNames(names) {
  const n = new Map();
  for (const name of names) { const k = infoTool({ name }).kind; n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n].map(([k, c]) => (c > 1 ? `${k} ×${c}` : k)).join(", ");
}

// One call as its argument ("git status", "src/a.ts"), its kind alone when it has none; the kind
// goes apart (argKind), never as a prefix (R2-3).
function infoCallLabel(name, args, cwd) {
  const t = infoTool({ name, arguments: args }, cwd);
  return { arg: t.arg || t.kind, argKind: t.kind };
}

const INFO_ARG_KEYS = ["command", "path", "url", "urls", "query", "question"];
const INFO_TOOL_CALL = /\btools\s*\.\s*(\w+)\s*\(/g;

// The literal arguments of a call written in the code, as far as a regex reads them:
// `command: "…"`, `path: '…'`, a template too (its ${…} shown as written).
function infoCodeArgs(text) {
  const args = {};
  for (const key of INFO_ARG_KEYS) {
    const m = new RegExp(`\\b${key}\\s*:\\s*(\`(?:[^\`\\\\]|\\\\.)*\`|"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*')`).exec(text);
    if (m) args[key] = m[1].slice(1, -1);
  }
  return Object.keys(args).length ? args : null;
}

// A script's arg before it has a result: its calls when the code names several, the one call
// with its literal argument, else its first line that isn't a comment or a lone bracket.
export function infoScriptArg(code, cwd) {
  return infoScriptCall(code, cwd).arg;
}

// The same with the kind of what the arg names: a call's kind, "calls" for a list of them, "code"
// for a line of the code.
function infoScriptCall(code, cwd) {
  const calls = [...code.matchAll(INFO_TOOL_CALL)];
  if (calls.length > 1) return { arg: infoCallNames(calls.map((m) => m[1])), argKind: "calls" };
  if (calls.length === 1) {
    const args = infoCodeArgs(code.slice(calls[0].index));
    if (args) return infoCallLabel(calls[0][1], args, cwd);
  }
  const line = code.split("\n").map((l) => l.trim()).find((l) => l && !/^(\/\/|\/\*|\*)/.test(l) && /[\w"'`]/.test(l));
  return { arg: line ?? firstLine(code).trim(), argKind: "code" };
}

// details.calls' arguments: JSON cut at some length, so read by regex when they don't parse.
function infoCutArgs(raw) {
  raw = String(raw ?? "");
  let args = null;
  try { args = JSON.parse(raw); } catch {
    args = {};
    for (const key of INFO_ARG_KEYS) {
      const v = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(raw)?.[1];
      if (v === undefined) continue;
      try { args[key] = JSON.parse(`"${v}"`); } catch { args[key] = v.replace(/\\n/g, "\n").replace(/\\(.)/g, "$1"); }
    }
  }
  return args && typeof args === "object" ? args : {};
}

// The calls a finished script made: Pi's nestedCalls, else details.calls. A nested call whose
// arguments were too big carries only argumentsBytes: its details.calls twin's cut ones name it,
// but `whole` stays false, so its lines aren't counted from them.
function infoNestedCalls(m) {
  const details = Array.isArray(m.details?.calls) ? m.details.calls : [];
  const nested = Array.isArray(m.nestedCalls?.calls) ? m.nestedCalls.calls : null;
  const byId = new Map(details.map((c) => [c?.id, c]));
  return (nested ?? details).filter((c) => c && typeof c.name === "string").map((c) => {
    const whole = Boolean(c.arguments && typeof c.arguments === "object");
    const d = byId.get(c.id);
    const raw = d?.args ?? c.args;
    const canon = infoCanonical(c.name, whole ? c.arguments : infoCutArgs(raw));
    // A path cut before its closing quote names no file.
    const pathKnown = whole || /"(?:path|file_path)"\s*:\s*"(?:[^"\\]|\\.)*"/.test(String(raw ?? ""));
    return { id: c.id, name: canon.name, error: c.status === "error", whole, pathKnown, args: canon.arguments,
      duration: typeof c.durationMs === "number" ? Math.round(c.durationMs) : null, errorText: c.error ?? d?.error ?? null,
      title: [c.title, d?.title].find((x) => typeof x === "string" && x.trim())?.trim() ?? null };
  });
}

// A finished script's arg from the calls it made; null when it made none (it threw first).
function infoNestedArg(calls, cwd) {
  if (calls.length > 1) return { arg: infoCallNames(calls.map((c) => c.name)), argKind: "calls" };
  return calls.length ? infoCallLabel(calls[0].name, calls[0].args, cwd) : null;
}

// Which commands bash-titles names (its wantsTitle): long, on several lines, or of several steps.
export function infoWantsTitle(command) {
  const text = String(command ?? "").trim();
  if (!text) return false;
  const steps = (text.match(/;|&&|\|\|?/g) ?? []).length;
  return text.length > 80 || text.includes("\n") || steps > 2;
}

// sha256 as hex, of a string's UTF-8 (a lone surrogate as U+FFFD, as Node encodes it), which
// bash-titles keys its cache by. Here rather than Herdr's crypto: this file is joined into two
// bundles with its imports dropped, and runs under node --test as is.
const INFO_PRIMES = [];
for (let n = 2; INFO_PRIMES.length < 64; n++) if (INFO_PRIMES.every((p) => n % p)) INFO_PRIMES.push(n);
const infoFrac = (x) => ((x - Math.floor(x)) * 4294967296) >>> 0;
const INFO_K = INFO_PRIMES.map((p) => infoFrac(Math.cbrt(p)));
const INFO_H = INFO_PRIMES.slice(0, 8).map((p) => infoFrac(Math.sqrt(p)));

function infoUtf8(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) c = 0x10000 + ((c - 0xd800) << 10) + (s.charCodeAt(++i) - 0xdc00);
    else if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

export function infoSha256(s) {
  const bytes = infoUtf8(s), bits = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bits >>> (i * 8)) & 0xff);
  const h = INFO_H.slice(), w = new Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < bytes.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = (bytes[o + i * 4] << 24) | (bytes[o + i * 4 + 1] << 16) | (bytes[o + i * 4 + 2] << 8) | bytes[o + i * 4 + 3];
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + INFO_K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, k].forEach((x, i) => { h[i] = (h[i] + x) | 0; });
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

// A script's key in ~/.pi/agent/bash-titles.json (its keyOf(scriptKey(code))).
export function infoScriptKey(code) {
  return infoSha256(`codemode\0${String(code).trim()}`.trim()).slice(0, 32);
}

// A command's key in ~/.pi/agent/bash-titles.json (its keyOf(command)).
export function infoCommandKey(command) {
  return infoSha256(String(command).trim()).slice(0, 32);
}

// Lines added and removed between two texts, line by line as a multiset (moves aren't changes).
// A text's lines: a last newline ends the last line, it doesn't start another.
const infoSplitLines = (text) => { const l = String(text).split("\n"); if (l.length > 1 && l.at(-1) === "") l.pop(); return l; };

export function infoLineDiff(before, after) {
  const count = new Map();
  for (const l of before ? infoSplitLines(before) : []) count.set(l, (count.get(l) ?? 0) + 1);
  let added = 0;
  for (const l of after ? infoSplitLines(after) : []) {
    const n = count.get(l) ?? 0;
    if (n > 0) count.set(l, n - 1);
    else added++;
  }
  let removed = 0;
  for (const n of count.values()) removed += n;
  return { added, removed };
}

// A path made absolute against `base` (the session's cwd, a git root), "." and ".." resolved,
// so a file named relatively and absolutely counts once.
function infoAbs(path, base) {
  if (typeof path !== "string" || !path) return null;
  if (path.startsWith("~")) return path;
  const full = path.startsWith("/") || !base ? path : `${base}/${path}`;
  const out = [];
  for (const part of full.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return `${full.startsWith("/") ? "/" : ""}${out.join("/")}`;
}

function infoAddLines(state, path, added, removed) {
  const f = state.files.get(path) ?? { added: 0, removed: 0 };
  f.added += added; f.removed += removed;
  state.files.set(path, f);
}

// bash-changes' record of a call (on its result, or a session entry for one that went on in the
// background): once per call. Returns the files it covers, whose edits and writes inside the same
// script it already counts.
function infoCountChanges(state, id, changes) {
  const covered = new Set();
  if (!changes || !Array.isArray(changes.files)) return covered;
  for (const f of changes.files) {
    const path = infoAbs(f?.path, changes.root ?? state.cwd);
    if (!path) continue;
    covered.add(path);
    state.touched.add(path);
    if (!state.changed.has(id)) infoAddLines(state, path, Number(f.added) || 0, Number(f.removed) || 0);
  }
  if (typeof id === "string") state.changed.add(id);
  return covered;
}

function countLines(state, call, covered = null) {
  const a = call.arguments ?? {};
  const path = infoAbs(a.path, state.cwd);
  if (!path) return;
  if (call.name === "edit" || call.name === "write") state.touched.add(path);
  let d = null;
  if (call.name === "edit") {
    const edits = Array.isArray(a.edits) ? a.edits : [{ oldText: a.oldText, newText: a.newText }];
    d = { added: 0, removed: 0 };
    for (const e of edits) {
      const x = infoLineDiff(e.oldText ?? "", e.newText ?? "");
      d.added += x.added; d.removed += x.removed;
    }
  } else if (call.name === "write") {
    // Against the last write when known; else the whole content is new.
    d = infoLineDiff(state.written.get(path) ?? "", a.content ?? "");
    state.written.set(path, a.content ?? "");
  }
  if (d && !covered?.has(path)) infoAddLines(state, path, d.added, d.removed);
}

// A call bash-titles names (a codemode script, a long bash command) has a title of its own:
// bash-titles.json is no longer needed for it.
function infoTitled(state, call) {
  if (!call.needsTitle || call.titled) return;
  call.titled = true;
  state.untitled--;
}

function apply(state, entry) {
  const t = ms(entry.timestamp);
  if (t) { state.last = t; state.started ??= t; }
  switch (entry.type) {
    case "session":
      state.cwd = entry.cwd ?? state.cwd;
      state.started = ms(entry.timestamp) ?? state.started;
      return;
    case "session_info":
      if (entry.name) state.name = entry.name;
      return;
    case "model_change":
      state.model = entry.modelId ?? state.model;
      return;
    case "thinking_level_change":
      state.thinking = entry.thinkingLevel ?? state.thinking;
      return;
    case "custom": {
      if (entry.customType === "bash-changes") { infoCountChanges(state, entry.data?.toolCallId, entry.data?.fileChanges); return; }
      // herdr-session's marker: when the call began to run (after its approval), what a running
      // row counts from. Kept apart from `started` (the message's time), which feeds the durations.
      if (entry.customType === "call-start") {
        const id = entry.data?.toolCallId, at = entry.data?.at;
        if (typeof id !== "string" || typeof at !== "number") return;
        const call = state.tools.get(id);
        if (call) call.ranFrom = at; else state.earlyStart.set(id, at);
        return;
      }
      // A title Pi learned after the result: the latest entry for a call counts.
      const id = entry.data?.toolCallId, title = entry.data?.title;
      if (entry.customType !== "bash-titles" || typeof id !== "string" || typeof title !== "string" || !title.trim()) return;
      const call = state.tools.get(id);
      if (!call) { state.early.set(id, title.trim()); return; }
      if (!call.needsTitle) return;
      call.lateTitle = title.trim();
      infoTitled(state, call);
      return;
    }
    case "compaction":
      state.compactions++;
      state.lastCompaction = t;
      state.pendingCompaction = true;
      return;
    case "message":
      break;
    default:
      return;
  }
  const m = entry.message ?? {};
  if (m.role === "user") { state.messages++; state.prompts++; }
  else if (m.role === "assistant") {
    state.messages++; state.replies++;
    if (m.model) state.model = m.model;
    if (m.thinkingLevel) state.thinking = m.thinkingLevel;
    const u = m.usage;
    if (u && (u.input || u.cacheRead || u.cacheWrite || u.output)) {
      const r = { input: u.input ?? 0, cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0, output: u.output ?? 0, afterCompaction: state.pendingCompaction };
      r.context = r.input + r.cacheRead + r.cacheWrite;
      // Round 3c: Pi's claude-code provider sums every request of a turn (the advisor's included)
      // into one usage; the carrier's iterations keep them apart. The conversation's context is its
      // last request's, never the sum (558k in a 279k session, 1M before a compaction).
      const its = m.diagnostics?.find?.((d) => Array.isArray(d?.details?.carrier?.message?.usage?.iterations))?.details.carrier.message.usage.iterations;
      const own = its?.filter((x) => x?.type === "message").at(-1);
      if (own) r.context = (own.input_tokens ?? 0) + (own.cache_read_input_tokens ?? 0) + (own.cache_creation_input_tokens ?? 0);
      state.requests.push(r);
      state.pendingCompaction = false;
      for (const k of ["input", "output", "cacheRead", "cacheWrite"]) state.totals[k] += r[k];
    }
    for (let b of Array.isArray(m.content) ? m.content : []) {
      if (b?.type !== "toolCall" || !b.id || state.tools.has(b.id)) continue;
      b = { ...b, ...infoCanonical(b.name, b.arguments) };
      state.tools.set(b.id, { ...infoTool(b, state.cwd), started: ms(m.timestamp) ?? t, duration: null, error: null, call: b,
        args: infoCapValue(b.arguments ?? {}), result: null, resultCut: false, finished: null });
      state.order.push(b.id);
      const call = state.tools.get(b.id);
      call.needsTitle = b.name === "codemode" || (b.name === "bash" && infoWantsTitle(b.arguments?.command));
      if (call.needsTitle) state.untitled++;
      if (state.earlyStart.has(b.id)) { call.ranFrom = state.earlyStart.get(b.id); state.earlyStart.delete(b.id); }
      if (state.early.has(b.id)) {
        if (call.needsTitle) { call.lateTitle = state.early.get(b.id); infoTitled(state, call); }
        state.early.delete(b.id);
      }
    }
  } else if (m.role === "toolResult") {
    const call = state.tools.get(m.toolCallId);
    if (!call) return;
    call.threw = m.isError === true;
    call.error = call.threw;
    call.finished = ms(m.timestamp) ?? t;
    state.lastResult = Math.max(state.lastResult ?? 0, call.finished ?? 0) || state.lastResult;
    // Pi's durationMs is when the call ran; without it, the reply's start is all there is.
    call.durationExact = typeof m.durationMs === "number";
    call.duration = call.durationExact ? m.durationMs : call.finished - (call.started ?? t);
    const text = resultText(m.content);
    call.result = text.length > RESULT_CAP ? text.slice(0, RESULT_CAP) : text;
    call.resultCut = text.length > RESULT_CAP;
    // Pi's edit result carries the diff with line numbers: the inspector shows it as is.
    const diff = m.details?.diff;
    if (typeof diff === "string") call.diff = infoParseDiff(diff.length > RESULT_CAP ? diff.slice(0, RESULT_CAP) : diff);
    const title = m.details?.title;
    if (call.needsTitle && typeof title === "string" && title.trim()) { call.title = title.trim(); infoTitled(state, call); }
    // Changes bash-changes saw happened, whether the call failed or not.
    const covered = infoCountChanges(state, m.toolCallId, m.details?.fileChanges);
    if (call.name === "codemode") {
      const calls = infoNestedCalls(m);
      const named = infoNestedArg(calls, state.cwd);
      if (named) { call.arg = named.arg; call.argKind = named.argKind; }
      // A failed nested call is an error, though the script caught it and went on.
      call.error ||= calls.some((c) => c.error);
      const outputs = m.details?.callOutputs ?? {};
      call.nested = calls.slice(0, INFO_NESTED_CAP).map((c, i) => {
        const t = infoTool({ name: c.name, arguments: c.args }, state.cwd);
        // Its result: the error, else the first lines of its output codemode kept.
        const out = outputs[c.id];
        const lines = Array.isArray(out?.lines) ? out.lines : [];
        const text = c.error && typeof c.errorText === "string" ? c.errorText : lines.join("\n");
        // Title first, as a top-level bash: none carries one yet, but bash-titles may name them.
        // A long command bash-titles named only in bash-titles.json (nested calls' titles aren't
        // in the session): keyed by its whole command, so not from details.calls' cut one.
        const wants = !c.title && c.name === "bash" && c.whole && infoWantsTitle(c.args.command);
        if (wants) state.untitledNested++;
        // An edit or write that kept no arguments and no readable path: its file is unknown.
        const lost = !c.pathKnown && (c.name === "edit" || c.name === "write");
        return { id: typeof c.id === "string" ? c.id : `${m.toolCallId}/${i + 1}`, name: c.name, kind: t.kind, arg: lost ? "File name not recorded" : c.title ?? t.arg, titled: Boolean(c.title), placeholder: lost, full: lost ? "Pi kept neither this call's arguments nor its path" : t.full ?? t.arg, path: lost ? null : infoAbs(t.path, state.cwd), wants,
          error: c.error, duration: c.duration, args: infoCapValue(c.args, INFO_NESTED_ARG_CAP),
          result: text.slice(0, INFO_NESTED_ARG_CAP), resultCut: text.length > INFO_NESTED_ARG_CAP || (!c.error && out?.total > lines.length) };
      });
      for (const c of calls) if (!c.error && c.whole) countLines(state, { name: c.name, arguments: c.args }, covered);
      // A step that kept no arguments still edited its file: by the path its cut arguments name.
      for (const c of calls) {
        if (c.error || c.whole || (c.name !== "edit" && c.name !== "write")) continue;
        const path = c.pathKnown ? infoAbs(c.args?.path, state.cwd) : null;
        if (path) state.touched.add(path); else state.unreadable++;
      }
    }
    // Lines count once the edit or write went through.
    else if (!call.threw) countLines(state, call.call, covered);
    delete call.call;
  }
}

// ---- What the inspector keeps per call: capped, so hundreds of calls stay small ---------

// The stored text of one call's result (and of each long argument string) stops here.
export const RESULT_CAP = 64 * 1024;
// The nested calls kept per script (its sub-rows), and the length of each one's strings.
const INFO_NESTED_CAP = 200;
const INFO_NESTED_ARG_CAP = 2048;
const ARG_STRING_CAP = 16 * 1024;

function resultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) => (b?.type === "text" ? b.text ?? "" : b?.type === "image" ? "[image]" : "")).join("\n");
}

// Arguments as given, long strings cut (a write's content, an edit's text).
export function infoCapValue(value, cap = ARG_STRING_CAP) {
  if (typeof value === "string") return value.length > cap ? `${value.slice(0, cap)}…` : value;
  if (Array.isArray(value)) return value.map((v) => infoCapValue(v, cap));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, infoCapValue(v, cap)]));
  return value;
}

// Pretty JSON as lines of colored parts: { indent, parts: [{ text, kind }] }, kind one of
// key, string, number, literal (true/false/null), punct.
export function infoJsonLines(value) {
  const lines = [];
  const walk = (v, indent, lead, tail) => {
    const head = lead ? [...lead] : [];
    if (v && typeof v === "object") {
      const array = Array.isArray(v);
      const entries = array ? v.map((x) => [null, x]) : Object.entries(v);
      const [open, close] = array ? ["[", "]"] : ["{", "}"];
      if (!entries.length) { lines.push({ indent, parts: [...head, { text: open + close + tail, kind: "punct" }] }); return; }
      lines.push({ indent, parts: [...head, { text: open, kind: "punct" }] });
      entries.forEach(([k, x], i) => {
        const key = k === null ? null : [{ text: JSON.stringify(k), kind: "key" }, { text: ": ", kind: "punct" }];
        walk(x, indent + 1, key, i < entries.length - 1 ? "," : "");
      });
      lines.push({ indent, parts: [{ text: close + tail, kind: "punct" }] });
      return;
    }
    const kind = typeof v === "string" ? "string" : typeof v === "number" ? "number" : "literal";
    const parts = [...head, { text: v === undefined ? "null" : JSON.stringify(v), kind }];
    if (tail) parts.push({ text: tail, kind: "punct" });
    lines.push({ indent, parts });
  };
  walk(value, 0, null, "");
  return lines;
}

// An edit call's change as diff lines: { sign: "-" | "+", text }, edit by edit.
export function infoEditDiff(args) {
  const edits = Array.isArray(args?.edits) ? args.edits : args?.oldText !== undefined ? [args] : [];
  const out = [];
  edits.forEach((e, i) => {
    if (i) out.push({ sign: " ", text: "⋯" });
    for (const l of String(e.oldText ?? "").split("\n")) out.push({ sign: "-", text: l });
    for (const l of String(e.newText ?? "").split("\n")) out.push({ sign: "+", text: l });
  });
  return out;
}

// Pi's edit diff ("+ 31 text", "- 30 text", "  27 text", "   ..." between hunks) as
// { lines: [{ sign: "+" | "-" | " ", num, text }], from, to }: from–to spans the changed lines.
export function infoParseDiff(diff) {
  const lines = [];
  let from = null, to = null;
  for (const raw of String(diff).split("\n")) {
    if (!raw.trim()) continue;
    const m = /^([+\- ])\s*(\d+) ?(.*)$/.exec(raw);
    if (!m) { lines.push({ sign: " ", num: null, text: "⋯" }); continue; }
    const num = Number(m[2]);
    lines.push({ sign: m[1], num, text: m[3] });
    if (m[1] !== " ") { from = from === null ? num : Math.min(from, num); to = to === null ? num : Math.max(to, num); }
  }
  return { lines, from, to };
}

// The first `max` lines of a result, and how many more there are.
export function infoResultLines(text, max = 200) {
  const lines = String(text ?? "").replace(/\n$/, "").split("\n");
  return { lines: lines.slice(0, max), more: Math.max(0, lines.length - max) };
}

// "16:48:27.954" (or "16:48:27" without `ms`), local time.
export function infoClock(msec, ms = true) {
  if (!msec) return "—";
  const d = new Date(msec), p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${ms ? `.${p(d.getMilliseconds(), 3)}` : ""}`;
}

// Feeds a chunk read from the file (`bytes` of it); returns whether anything new was applied.
export function infoFeed(state, chunk, bytes = infoUtf8Length(chunk)) {
  state.offset += bytes;
  const text = state.rest + chunk;
  const lines = text.split("\n");
  state.rest = lines.pop() ?? "";
  let changed = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    apply(state, entry);
    changed = true;
  }
  return changed;
}

// ---- What the panel shows ------------------------------------------------------------

export function infoContext(state, window = 1_000_000) {
  const last = state.requests.at(-1);
  const used = last?.context ?? null;
  return { used, window, ratio: used === null ? 0 : used / window, compactions: state.compactions };
}

// Context size per request (oldest first) for a sparkline: { ratio, afterCompaction }.
export function infoSpark(state, window = 1_000_000, max = 72) {
  return state.requests.slice(-max).map((r) => ({ ratio: r.context / window, afterCompaction: r.afterCompaction }));
}

// The Context expansion's step chart (round 3): the last `max` requests' context, scaled to their
// peak (round 3b: at 6 % of the window the line lay on the floor), and a tick on the boundary
// before the first request after each compaction (at 1 for one no request followed yet). A tick
// within LABEL_GAP of the last labelled one keeps no label: the labels would overlap.
const LABEL_GAP = 0.25;
export function infoContextChart(state, { max = 72 } = {}) {
  const shown = state.requests.slice(-max), n = shown.length;
  if (!n) return null;
  const peak = Math.max(1, ...shown.map((r) => r.context));
  const bars = shown.map((r) => ({ ratio: r.context / peak }));
  const at = shown.flatMap((r, i) => (r.afterCompaction ? [i / n] : []));
  if (state.pendingCompaction) at.push(1);
  let last = -Infinity;
  const ticks = at.map((x) => { const label = x - last >= LABEL_GAP; if (label) last = x; return { at: x, label }; });
  const caption = n === 1 ? "1 request" : n < state.requests.length ? `Last ${n} requests` : `All ${n} requests`;
  return { bars, ticks, caption, ceiling: `peak ${infoTokens(peak)}` };
}

// "3 prompts · 76 replies · started 52m ago": the session name's tooltip (round 3).
export function infoSessionLine(state, now) {
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const counts = state.prompts + state.replies ? `${plural(state.prompts, "prompt", "prompts")} · ${plural(state.replies, "reply", "replies")}` : "No prompts yet";
  return state.started ? `${counts} · started ${infoAge(now - state.started)} ago` : counts;
}

// A command as a row or the status line shows it (round 3): without a leading "cd <dir> &&" (or ";"),
// and a program run by its path as its name, so the program is never what the cut takes. The
// tooltip keeps the whole command.
export function infoCommandText(cmd) {
  if (typeof cmd !== "string") return cmd;
  let s = cmd.trimStart();
  for (let m; (m = /^cd\s+\S+\s*(?:&&|;)\s*(?=\S)/.exec(s));) s = s.slice(m[0].length);
  // A first word with "=" is an env assignment, not a program.
  return s.replace(/^(?:\.{0,2}|~)?\/?(?:[^\s/=]+\/)+([^\s/=]+)(?=\s|$)/, "$1");
}

// A limit meter's right side: the gap to a steady pace, then when it resets, each with its word:
// "13% ahead · resets in 3h 44m", "4% behind · resets in 3 days" (the gap left out under 1 %).
// Round 3b: what the right side can't vouch for, it says instead: "reset 5m ago" once the reset has
// passed (the % is from before it; it wins), else "updated 12m ago" when the usage file is stale.
export function infoMeterRight(w, key, { now, staleFor = null }) {
  if (w.resetsAt && w.resetsAt <= now) return `reset ${infoAge(now - w.resetsAt)} ago`;
  if (staleFor !== null) return `updated ${infoAge(staleFor)} ago`;
  if (!w.resetsAt) return "";
  const left = w.resetsAt - now, d = Math.round(left / 86400000);
  const resets = `resets in ${key === "week" && left >= 86400000 && d >= 1 ? `${d} day${d > 1 ? "s" : ""}` : infoSpan(left)}`;
  const gap = typeof w.ahead === "number" ? Math.round(w.ahead * 100) : 0;
  return gap ? `${Math.abs(gap)}% ${gap > 0 ? "ahead" : "behind"} · ${resets}` : resets;
}

// A model id as people say it (round 3): "claude-opus-5-5" → "Opus 5.5", "claude-3-5-sonnet-…"
// → "Sonnet 3.5"; a date suffix dropped; any other id unchanged.
export function infoModelName(id) {
  if (typeof id !== "string") return id ?? null;
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  let m = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  if (m) return `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
  m = /^claude-(\d+)(?:-(\d{1,2}))?-(opus|sonnet|haiku)(?:-\d{8})?$/.exec(id);
  if (m) return `${cap(m[3])} ${m[1]}${m[2] ? `.${m[2]}` : ""}`;
  return id;
}

// The line under the session name (round 3): the status (never cut), then the model and the
// thinking level (cut first; "off" omitted).
export function infoHeadLine(line, model, thinking) {
  const rest = [infoModelName(model), thinking && thinking !== "off" ? thinking : null].filter(Boolean).join(" · ");
  return { status: line.text, rest };
}

// A limit the panel can't vouch for (round 3c): its reset has passed or its usage is stale. Its %
// and bar are drawn muted, without warning colours or the pace notch.
export function infoMeterMuted(w, { now, staleFor = null }) {
  return Boolean(w.resetsAt && w.resetsAt <= now) || staleFor !== null;
}

// The Context meter's right side: "59k of 1M", "(assumed)" when the model's maximum is unknown.
export function infoContextRight(used, window, known) {
  return `${infoTokens(used)} of ${infoTokens(window)}${known ? "" : " (assumed)"}`;
}

// The overview's Edited row: the count first, "+" when some edit kept no file name.
// Round 3b: no "+" (it wasn't explained): the edits with no file name are a row in the detail.
export function infoEditedText(e) {
  const n = e.files.length;
  if (!n) return infoUnnamedText(e.unnamed ?? 0) ?? "No files edited yet";
  return `${n} file${n === 1 ? "" : "s"} edited`;
}

// The overview's count of files edited outside the repo (round 3b), or null.
export function infoOutsideText(n) {
  return n > 0 ? `+${n} outside repo` : null;
}

// An edit Pi kept neither the arguments nor the path of, as its row says it (round 3c), or null.
export function infoUnnamedText(n) {
  return n > 0 ? `File name not recorded${n > 1 ? ` (${n} edits)` : ""}` : null;
}

export function infoFilesMeta(n, exact) {
  const files = `${n} file${n === 1 ? "" : "s"}`;
  return exact ? `${files} · since start` : files;
}

// A call's meta under its title: its time, then its clock range when exact.
// Round 3b: one time when it started and ended in the same second; a step (no clock of its own)
// says when its script ended, as the script's; a call cut off: "Stopped".
export function infoCallMeta(c, state, scriptEnd = null, now = Date.now()) {
  // Its elapsed time from herdr-session's start marker, as its row counts it.
  if (state === "running") return typeof c.ranFrom === "number" ? `Running for ${infoElapsed(now - c.ranFrom)}` : "Running";
  if (state === "no-result") return "Stopped";
  const d = infoRowDuration(c.duration);
  if (!d) return "No timing";
  const fin = c.level === 0 && c.finished ? c.finished : null, clock = (t) => infoClock(t, false);
  if (c.startedExact && fin) return Math.floor(c.startedExact / 1000) === Math.floor(fin / 1000) ? `Took ${d} at ${clock(fin)}` : `Took ${d}, from ${clock(c.startedExact)} to ${clock(fin)}`;
  if (fin) return `Took ${d}, finished at ${clock(fin)}`;
  if (c.level === 1 && scriptEnd) return `Took ${d}, in a script that ended at ${clock(scriptEnd)}`;
  return `Took ${d}`;
}

// The Context expansion's text lines, figures first.
// Round 3b: one plain line for the cache (none before any request), then the compactions.
export function infoContextLines(cache, ctx, now) {
  const n = ctx.compactions ?? 0;
  const comp = n ? `Compacted ${n === 1 ? "once" : `${n} times`}${ctx.lastCompaction ? `, ${infoAge(now - ctx.lastCompaction)} ago` : ""}` : "Not compacted yet";
  const hit = cache.session === null || cache.session === undefined ? null : `${Math.round(cache.session * 100)}% of input reused from cache`;
  return [hit, comp].filter(Boolean);
}

const hit = (r) => { const all = r.input + r.cacheRead + r.cacheWrite; return all ? r.cacheRead / all : null; };

export function infoCache(state) {
  const last = state.requests.at(-1);
  return { last: last ? hit(last) : null, session: hit(state.totals), read: state.totals.cacheRead, written: state.totals.cacheWrite, input: state.totals.input, output: state.totals.output };
}

// Tool calls newest first; `running` = no result yet. A codemode call (a long bash command) is named
// by its result's details.title, else by its latest bash-titles session entry, else by `titles`
// (bash-titles.json, for older sessions and running scripts, once infoKeyTitles keyed the call;
// a title ending in "…" was cut by an old limit: none), else by its own arg.
export function infoTools(state, titles = null) {
  return state.order.slice().reverse().map((id) => {
    const c = state.tools.get(id);
    const unrecorded = c.kind === "code" && c.threw === true && !c.nested?.length;
    const fromFile = (key) => { const x = titles?.[key]; return typeof x === "string" && x && !x.endsWith("…") ? x : null; };
    let arg = c.title ?? c.lateTitle ?? c.arg;
    if (c.titleKey && !c.titled) arg = fromFile(c.titleKey) ?? arg;
    const nested = titles && c.nested ? c.nested.map((sub) => (sub.titleKey && fromFile(sub.titleKey) ? { ...sub, arg: fromFile(sub.titleKey), titled: true } : sub)) : c.nested;
    return { id: c.id, kind: c.kind, name: c.name, arg, argKind: c.argKind ?? null, titled: arg !== c.arg, full: c.full ?? c.arg, path: c.path, started: c.started, ranFrom: c.ranFrom ?? null, duration: c.duration, error: c.error, running: c.duration === null,
      threw: c.threw ?? null, nested: nested ?? null,
      // Round 3b: only a tool call fails (the filled dot, what "failed N" counts); a script is a
      // container, with the hollow dot when it threw or a step failed (`threw` tells which).
      failed: (c.kind !== "code" || unrecorded) && c.threw === true, stepFailed: c.kind === "code" && !unrecorded && (c.threw === true || Boolean(c.nested?.some((n) => n.error))),
      // Round 3c: a script that threw with no recorded step stands in for its unrecorded calls: one
      // failed call (under "other"), so its failure is never lost.
      unrecorded,
      startedExact: c.durationExact && c.finished ? c.finished - c.duration : null, untitled: c.name === "codemode" && !c.title && !c.lateTitle && arg === c.arg,
      args: c.args, result: c.result, resultCut: c.resultCut, finished: c.finished, diff: c.diff ?? null };
  });
}

const INFO_KINDS = { bash: ["bash"], read: ["read"], edit: ["edit", "write"], ask: ["ask"] };
const infoFailedKind = (k) => k === "failed" || k === "errors";
// Tool calls of no chip's kind (Grep, Glob, …): "other". A script ("code") is a container, no call.
const INFO_KNOWN = ["bash", "read", "edit", "write", "ask", "code"];
const infoOther = (k) => !INFO_KNOWN.includes(k);
// A row the chips count: a tool call, or a script standing in for calls Pi didn't record.
const infoIsCall = (r) => r.kind !== "code" || r.unrecorded === true;
const infoIsOther = (r) => infoOther(r.kind) || r.unrecorded === true;

// A listed call under a kind filter ("all", "bash", "read", "edit", "ask", "errors"): null when
// left out. A script is kept for the calls it made, with only those as its sub-rows.
export function infoKeep(c, kind) {
  const kinds = INFO_KINDS[kind], other = kind === "other";
  if (!infoFailedKind(kind) && !kinds && !other) return c;
  const is = (k) => (other ? infoOther(k) : kinds.includes(k));
  const pick = infoFailedKind(kind) ? (n) => n.error : (n) => is(n.kind);
  const matched = c.nested?.filter(pick) ?? [];
  if (other && c.unrecorded) return c;
  if (infoFailedKind(kind) ? !c.error && !c.failed && !matched.length : !is(c.kind) && !matched.length) return null;
  // steps keeps them all: an untitled script is named after all its steps, not the shown ones.
  // context: kept only for the steps that match (R2-2: its text muted, counted apart).
  const context = !(infoFailedKind(kind) ? c.failed : is(c.kind)) || undefined;
  return c.nested ? { ...c, nested: matched, steps: c.steps ?? c.nested, context } : c;
}

const INFO_LISTS = ["calls", "files"];
const INFO_FILTERS = ["all", "bash", "read", "edit", "ask", "other", "failed"];
export const INFO_VIEW = { detail: null, from: null, kind: "all", sel: null, all: false, collapsed: [], context: false, outside: false, fill: null, usageFile: null };

// The panel's state after a nix-info.<verb> command (keys, scripts), or null for one it doesn't
// know. detail:<calls|files> ("detail:" the overview), kind:<filter>, select:<call id> (the call
// pushed over its list; "select:" pops it), next / prev (through `ids`, the listed calls), back,
// all, toggle:<script id> (collapse), open:/close:<context|outside>, fill:<color> (the corner
// check's), reset. Back keeps the filter, the selection and Show all (D10).
export function infoViewCommand(view, command, ids = []) {
  const i = command.indexOf(":"), verb = i < 0 ? command : command.slice(0, i), arg = i < 0 ? null : command.slice(i + 1);
  const pop = (v) => ({ ...v, detail: v.from, from: null });
  if (command === "reset") return { ...INFO_VIEW };
  if (verb === "detail" && arg !== null) return arg === "" ? { ...view, detail: null, from: null } : INFO_LISTS.includes(arg) ? { ...view, detail: arg, from: null } : null;
  if (verb === "kind" && arg !== null) return INFO_FILTERS.includes(arg) ? { ...view, detail: "calls", from: null, kind: arg } : null;
  if (verb === "select" && arg !== null) {
    if (!arg) return view.detail === "call" ? pop(view) : view;
    return { ...view, detail: "call", from: view.detail === "call" ? view.from : view.detail, sel: arg };
  }
  if ((command === "next" || command === "prev") && view.sel) {
    const at = ids.indexOf(view.sel);
    if (at < 0) return view;
    return { ...view, sel: ids[Math.max(0, Math.min(ids.length - 1, at + (command === "next" ? 1 : -1)))] };
  }
  if (command === "back") return view.detail === "call" ? pop(view) : { ...view, detail: null, from: null };
  if (command === "all") return { ...view, all: true };
  if (verb === "toggle" && arg) return { ...view, collapsed: view.collapsed.includes(arg) ? view.collapsed.filter((x) => x !== arg) : [...view.collapsed, arg] };
  if ((verb === "open" || verb === "close") && (arg === "context" || arg === "outside")) return { ...view, [arg]: verb === "open" };
  if (verb === "fill" && arg !== null) return { ...view, fill: arg || null };
  // The limits read from a fixture file instead of claude-usage.json (the shots' stale states).
  if (verb === "usage" && arg !== null) return { ...view, usageFile: arg || null };
  return null;
}

// The rows listed: each call at level 0, a script's calls under it at level 1, in call order.
export function infoRows(calls) {
  return calls.flatMap((c) => [{ ...c, level: 0 }, ...(c.nested ?? []).map((n) => ({
    id: n.id, parent: c.id, level: 1, name: n.name, kind: n.kind, arg: n.arg, titled: Boolean(n.titled), placeholder: Boolean(n.placeholder), full: n.full, path: n.path, duration: n.duration,
    error: n.error, threw: n.error, failed: n.error, stepFailed: false, startedExact: null, untitled: false, running: false, started: null, finished: null, args: n.args, result: n.result, resultCut: n.resultCut, diff: null, nested: null,
  }))]);
}

// R2-1: an untitled script that finished with one step, as one row: the script's id, time and
// state, the step's kind and text (its type rule). Null for any other call. Decided on all its
// steps (steps, under a filter), so a filter never merges a script of several.
export function infoMergedRow(c) {
  const all = c.steps ?? c.nested;
  if (c.kind !== "code" || !c.untitled || c.running || all?.length !== 1) return null;
  const [s] = all;
  const tip = c.threw === true && s.error ? "Script and its step failed" : `Script with 1 step${s.duration !== null && s.duration !== undefined ? ` · step took ${infoRowDuration(s.duration)}` : ""}`;
  // The row is the step: its failure is the filled dot; a script that threw on its own, hollow.
  return { ...c, level: 0, merged: true, kind: s.kind, name: s.name, arg: s.arg, full: s.full, path: s.path, titled: Boolean(s.titled), placeholder: Boolean(s.placeholder),
    failed: Boolean(s.error), stepFailed: !s.error && c.threw === true,
    // Never context: under a filter the step is what matched, and the row is the step.
    argKind: null, untitled: false, nested: null, steps: null, context: undefined, tip };
}

// The rows a list shows (Calls, Recent calls): a merged row for a one-step script, else the call
// and its steps unless collapsed. infoRows stays unmerged: counts, chips and the call view use it.
export function infoListRows(calls, collapsed = []) {
  return calls.flatMap((c) => {
    const merged = infoMergedRow(c);
    if (merged) return [merged];
    return collapsed.includes(c.id) || !c.nested?.length ? [{ ...c, level: 0 }] : infoRows([c]);
  });
}

// A filter chip's count (round 3c, the person's option B): exact under 1,000, then "1k", "4.4k",
// "12k", so seven chips fit one line; the chip's tooltip and the list header keep the exact number.
export function infoChipCount(n) {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return k < 9.95 ? `${Math.round(k * 10) / 10}k` : `${Math.round(k)}k`;
}

// 1467 → "1,467".
export function infoNum(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// The Calls meta (round 3b), in calls as the chips count them: "latest 200 of 214 calls" when the
// list is capped, nothing otherwise.
export function infoListMeta(shown, total, capped) {
  return capped ? `latest ${infoNum(shown)} of ${infoNum(total)} calls` : "";
}

// The calls the listed rows hold, as the chip of `kind` counts them: a script row holds none
// (a container), a merged row its step, a context row none; under "failed", the filled dots.
export function infoCallsIn(rows, kind) {
  return rows.filter((r) => infoIsCall(r) && !r.context && (!infoFailedKind(kind) || r.failed)).length;
}

export function infoShowAll(total) {
  return "Show all";
}

// A list row's time, as the call view says it: "<0.1s" for an instant call, blank without timing.
export function infoRowDuration(msec) {
  if (msec === null || msec === undefined) return "";
  return msec < 100 ? "<0.1s" : infoDuration(msec);
}

// The kind whose icon a row shows (round 3c): a script named after its one call and with no steps
// listed (a running one, before Pi records them) shows that call's icon, as a merged row does.
const INFO_ICON_KINDS = ["bash", "read", "edit", "write", "ask", "fetch"];
export function infoRowIcon(c) {
  return c.kind === "code" && !c.titled && !c.nested?.length && INFO_ICON_KINDS.includes(c.argKind) ? c.argKind : c.kind;
}

// A row's time column (round 3b): the duration; "stopped" when it was cut off (no "No result").
// A running call shows its elapsed time to the tenth ("12.3s"): that it runs goes without saying.
// Counted from herdr-session's call-start marker only; "running" without it (awaiting approval, a
// Claude Code session, a Pi started before the marker existed): the message's time isn't the start.
export function infoRowTime(c, state, now = Date.now()) {
  if (state === "running") return typeof c.ranFrom === "number" ? infoElapsed(now - c.ranFrom) : "running";
  return state === "no-result" ? "stopped" : infoRowDuration(c.duration);
}

// 12340 → "12.3s", 65250 → "1m 05.2s", past an hour "1h 02m" (tenths no longer matter there).
export function infoElapsed(msec) {
  const tenths = Math.floor(Math.max(0, msec) / 100), s = tenths / 10;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${(s % 60).toFixed(1).padStart(4, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

// R2-6: a file as its name and a short folder. In the repo the last folder segment; outside, its
// anchor (/ or ~) and last segment: "/tmp/…/scratch". tip: the repo-relative or whole path.
export function infoFolder(path, root, home) {
  const p = String(path ?? "");
  const cut = p.lastIndexOf("/"), name = p.slice(cut + 1), dir = cut < 0 ? "" : p.slice(0, cut);
  if (root && p.startsWith(root + "/")) {
    const rel = p.slice(root.length + 1);
    const segs = rel.split("/").slice(0, -1);
    return { name, folder: segs.at(-1) ?? "", tip: rel };
  }
  // macOS's /tmp, /var and /etc live in /private: named as typed.
  if (/^\/private\/(tmp|var|etc)(\/|$)/.test(dir)) return { ...infoFolder(p.slice("/private".length), root, home), tip: p };
  const inHome = home && (dir === home || dir.startsWith(home + "/"));
  const anchor = inHome ? "~" : "";
  const segs = (inHome ? dir.slice(home.length) : dir).split("/").filter(Boolean);
  const folder = !segs.length ? anchor || "/"
    : inHome ? (segs.length === 1 ? `~/${segs[0]}` : `~/…/${segs.at(-1)}`)
    : segs.length <= 2 ? `/${segs.join("/")}` : `/${segs[0]}/…/${segs.at(-1)}`;
  return { name, folder, tip: p };
}

// ---- R2-4: quiet colours from the theme, to contrast targets ------------------------------

const rgb = (hex) => { const h = String(hex).replace("#", ""); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const lum = (hex) => {
  const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
// WCAG's contrast ratio of two #rrggbb colours.
export function infoContrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const mix = (a, b, f) => "#" + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * f).toString(16).padStart(2, "0")).join("");
// The least of the foreground mixed into `base` that reaches `ratio` against `against`.
const toward = (base, fg, against, ratio) => {
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) { const f = (lo + hi) / 2; if (infoContrast(mix(base, fg, f), against) >= ratio) hi = f; else lo = f; }
  return mix(base, fg, hi);
};

// critique-2 §6's targets, met in any theme (a little over each, against rounding): meter track
// ≥ 1.25:1 to the island, fill ≥ 3.5:1 to the track, pace notch and chevrons ≥ 3:1 to the island
// (as drawn),
// tree guide ≈ 1.4:1; code blocks one step above the island (its surface).
export function infoTones(t) {
  const track = toward(t.chrome, t.foreground, t.chrome, 1.3);
  return {
    track, fill: toward(track, t.foreground, track, 3.6),
    // Round 3d: the fill of a limit it can't vouch for, half the normal fill's contrast.
    muted: toward(track, t.foreground, track, 1.8),
    notch: toward(t.chrome, t.foreground, t.chrome, 3.4), // A 10 pt chevron's antialiased strokes measure about a quarter under its colour: 4.5 for ≥ 3.
    chevron: toward(t.chrome, t.foreground, t.chrome, 4.5),
    guide: toward(t.chrome, t.foreground, t.chrome, 1.4), code: t.surface,
  };
}

// Calls made, nested included, and those that failed themselves (D6).
export function infoCounts(tools) {
  const n = infoKindCounts(tools);
  return { calls: n.all, failed: n.failed };
}

// The filter chips' counts: matching calls, nested included.
export function infoKindCounts(tools) {
  // Round 3b: tool calls only (a script is a container), so the kinds add up to all.
  const rows = infoRows(tools).filter(infoIsCall), n = (f) => rows.filter(f).length;
  return { all: rows.length, bash: n((r) => r.kind === "bash"), read: n((r) => r.kind === "read"), edit: n((r) => r.kind === "edit" || r.kind === "write"),
    ask: n((r) => r.kind === "ask"), other: n(infoIsOther), failed: n((r) => r.failed) };
}

// "running" while the agent works, "no-result" when it stopped without one (F3), else "done".
export function infoCallState(c, working) {
  return c?.running ? (working ? "running" : "no-result") : "done";
}

// When the last result came (ms), or null.
export function infoIdleSince(state) {
  return state.lastResult ?? null;
}

// The status block's line (D1): from Herdr's status for the pane ("working", "blocked", "done",
// "idle"); the session only names the running call. `since`: when Herdr saw it start working.
export function infoStatusLine({ status, since, state, tools, now }) {
  if (status === "blocked") return { tone: "waiting", text: "Waiting for you" };
  const open = tools.find((c) => c.running);
  if (status === "working") {
    // Round 3: the running command on a line of its own, the essential part, never cut by the clock.
    const text = since ? `Working ${infoDuration(Math.max(100, now - since))}` : "Working";
    return open ? { tone: "working", text, call: open.arg || open.name } : { tone: "working", text };
  }
  if (open && tools[0] === open) return { tone: "stopped", text: "Stopped mid-call" };
  const idle = infoIdleSince(state);
  return idle ? { tone: "idle", text: `Idle ${infoAge(now - idle)}` } : { tone: "idle", text: "No calls yet" };
}

// A meter's colour (D2): "warning" from 80 %, "error" from 95 %.
export function infoMeterTone(ratio) {
  return ratio >= 0.95 ? "error" : ratio >= 0.8 ? "warning" : "normal";
}


// The files the session edited (O3): those under `root` (rel, name, dir), the others apart, and
// whether some edit kept no path (then the count is a floor).
export function infoEdited(state, root) {
  const dir = root ? root.replace(/\/+$/, "") + "/" : null;
  const files = [], outside = [];
  for (const path of state.touched) {
    if (dir && path.startsWith(dir)) {
      const r = path.slice(dir.length), cut = r.lastIndexOf("/");
      files.push({ path, rel: r, name: r.slice(cut + 1), dir: cut < 0 ? "" : r.slice(0, cut) });
    } else outside.push({ path });
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  outside.sort((a, b) => a.path.localeCompare(b.path));
  return { files, outside, atLeast: state.unreadable > 0, unnamed: state.unreadable };
}

// git's per-file view of the session's files: `git diff --numstat <base>` and `--name-status`,
// plus the untracked files (status A) with their line counts.
export function infoGitFiles(numstat, nameStatus, untracked = [], untrackedLines = {}) {
  const out = {};
  for (const l of String(nameStatus).split("\n")) {
    const [st, ...rest] = l.split("\t");
    if (st && rest.length) out[rest.at(-1)] = { status: st[0], added: null, removed: null };
  }
  for (const l of String(numstat).split("\n")) {
    const [a, r, ...rest] = l.split("\t");
    if (!rest.length) continue;
    const p = rest.at(-1);
    out[p] = { status: out[p]?.status ?? "M", added: a === "-" ? null : Number(a), removed: r === "-" ? null : Number(r) };
  }
  for (const p of untracked) out[p] = { status: "A", added: untrackedLines[p] ?? null, removed: 0 };
  return out;
}

// A16: the overview's recent calls, cut to the latest few at the top level (no steps): they
// say what the agent is doing now; the counter's link opens the whole list (Calls).
export const INFO_RECENT = 3;
export function infoRecent(running = [], history = [], n = INFO_RECENT) {
  return [...running, ...history].slice(0, n);
}

// The calls ↑/↓ walk in a call (D7): the list it was opened from. The Calls rows as listed, or
// the overview's recent calls as it shows them (top level only).
export function infoNavIds(view, listed, recent) {
  if (view.detail === "calls" || (view.detail === "call" && view.from === "calls")) return listed.map((r) => r.id);
  return recent.map((c) => c.id);
}

// An untitled script as its steps: "4 steps: read, edit, write" (kinds in order of first use).

export function infoStepsLabel(nested) {
  if (!nested?.length) return null;
  const kinds = [...new Set(nested.map((n) => n.kind))];
  return `${nested.length} step${nested.length > 1 ? "s" : ""}: ${kinds.join(", ")}`;
}

// Works out the bash-titles.json keys of up to `max` calls that lack a title (infoTools looks them
// up): the sha256 is slow under Herdr's JS, which interrupts a mod busy too long between two
// awaits, so a session of hundreds of scripts is keyed a few at a time. Whether some are left.
export function infoKeyTitles(state, max = Infinity) {
  let n = 0;
  for (const id of state.order) {
    const c = state.tools.get(id);
    if (c.needsTitle && !c.titled && !c.titleKey) {
      if (n++ >= max) return true;
      c.titleKey = c.name === "codemode" ? infoScriptKey(c.full) : infoCommandKey(c.full);
    }
    for (const sub of c.nested ?? []) {
      if (!sub.wants || sub.titleKey) continue;
      if (n++ >= max) return true;
      sub.titleKey = infoCommandKey(sub.full);
    }
  }
  return false;
}

// Whether bash-titles.json could name a call: some codemode call has no title of its own.
export function infoNeedsTitles(state) {
  return state.untitled > 0 || state.untitledNested > 0;
}

export function infoRunning(state) {
  return infoTools(state).filter((c) => c.running);
}

// When the latest tool call started (ms), or null.
export function infoLastCall(state) {
  const id = state.order.at(-1);
  return id ? state.tools.get(id).started ?? null : null;
}

// The files edits and writes touched, most changed first: { path, rel, added, removed }.
export function infoFiles(state) {
  return [...state.files].filter(([, d]) => d.added || d.removed)
    .map(([path, d]) => ({ path, rel: rel(path, state.cwd), added: d.added, removed: d.removed }))
    .sort((a, b) => b.added + b.removed - (a.added + a.removed) || a.rel.localeCompare(b.rel));
}

export const INFO_CATEGORIES = ["Code", "Tests", "Config", "Docs", "Styles"];

// A path's category, first match wins.
export function infoCategory(path) {
  const p = String(path), file = p.split("/").pop() ?? "";
  if (/(^|\/)(tests?|__tests__)\//.test(p) || /\.(test|spec)\.[^/]+$/.test(file) || /_test\.[^/]+$/.test(file)) return "Tests";
  if (/\.(md|mdx|txt)$/i.test(file) || /(^|\/)docs\//.test(p)) return "Docs";
  if (/\.(css|scss|less)$/i.test(file)) return "Styles";
  if (/\.(nix|json|toml|ya?ml|lock|ini)$/i.test(file) || /\.env/.test(file) || file.startsWith(".") || /(^|\/)layouts\//.test(p)) return "Config";
  return "Code";
}

// Lines per category, in the fixed order, without the empty ones; and the files touched.
export function infoLines(state) {
  const by = new Map(INFO_CATEGORIES.map((c) => [c, { category: c, files: 0, added: 0, removed: 0 }]));
  for (const [path, d] of state.files) {
    if (!d.added && !d.removed) continue;
    const row = by.get(infoCategory(path));
    row.files++; row.added += d.added; row.removed += d.removed;
  }
  const rows = [...by.values()].filter((r) => r.files);
  return { rows, files: rows.reduce((n, r) => n + r.files, 0) };
}

export const FIVE_HOURS = 5 * 3600 * 1000;
export const SEVEN_DAYS = 7 * 86400 * 1000;

// The normal pace: how much of a window has gone by (0–1), from when it resets; null when unknown.
export function infoPace(resetsAt, length, now = Date.now()) {
  if (typeof resetsAt !== "number" || !(length > 0)) return null;
  return Math.max(0, Math.min(1, 1 - (resetsAt - now) / length));
}

// ~/.pi/agent/claude-usage.json (herdr-session's) as the panel reads it. Utilization is 0–1;
// stale when the file is older than 25 minutes: more than two of the 10-minute asks missed
// (herdr-session's poll.ts, also run while idle by a launchd agent). Each window has its pace, how far usage
// is ahead of it (negative: under it). herdr-session's tokens-left estimate isn't read: the
// panel doesn't show it (round 3).
export function infoUsage(record, now = Date.now()) {
  if (!record || (!record.fiveHour && !record.sevenDay)) return null;
  const stale = now - (record.at ?? 0) > 25 * 60 * 1000;
  const window = (w, length) => {
    if (!w || typeof w.utilization !== "number") return null;
    const resetsAt = typeof w.resetsAt === "number" ? w.resetsAt * 1000 : null;
    const pace = infoPace(resetsAt, length, now);
    return { ratio: w.utilization, resetsAt, pace, ahead: pace === null ? null : w.utilization - pace };
  };
  return { at: record.at ?? null, stale, fiveHour: window(record.fiveHour, FIVE_HOURS), sevenDay: window(record.sevenDay, SEVEN_DAYS), overage: record.usingOverage === true, overageStatus: record.overageStatus ?? null };
}

// ---- Formatting ----------------------------------------------------------------------

// 412000 → "412k", 1400000 → "1.4M", 8600 → "8.6k" (one decimal under 10).
export function infoTokens(n) {
  if (n === null || n === undefined) return "—";
  const unit = (v, s) => `${v < 10 ? (Math.round(v * 10) / 10).toString() : Math.round(v)}${s}`;
  if (n >= 1_000_000) return unit(n / 1_000_000, "M");
  if (n >= 1000) return unit(n / 1000, "k");
  return String(n);
}

// 120 → "0.1s", 2400 → "2.4s", 242000 → "4m 02s", 3 h → "3h 05m".
export function infoDuration(msec) {
  if (msec === null || msec === undefined) return "";
  // Instant calls say nothing; the column keeps its width.
  if (msec < 100) return "";
  const s = msec / 1000;
  if (s < 60) return `${s < 10 ? (Math.round(s * 10) / 10).toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(Math.floor(s % 60)).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

// A span from now: "2h 10m", "4d", "35m"; for "in …" or "… ago".
export function infoSpan(msec) {
  const m = Math.max(0, Math.round(msec / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

// The session's age: "3h", "2d", "12m".
export function infoAge(msec) {
  const m = Math.max(0, Math.floor(msec / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The panel's loop is stuck when it hasn't beaten for `stall` ms, or, while it waits on a bounded
// call, for that call's limit (`pendingUntil`). Herdr stops a continuation that runs past ~0.5 s and
// the promises behind it never settle, so a stuck loop can only be seen from outside it.
export function infoLoopStuck({ beatAt, pendingUntil = null, now, stall }) {
  if (typeof beatAt !== "number") return false;
  return now > Math.max(beatAt + stall, pendingUntil ?? 0);
}

// What the panel records of a failed turn or a restart (data/nix-info/last-error.json, the dump).
export function infoLoopError(error, stage, at) {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error && error.stack ? String(error.stack).split("\n").slice(0, 6).join("\n") : null;
  return { at, iso: new Date(at).toISOString(), stage: stage ?? null, message, stack };
}
