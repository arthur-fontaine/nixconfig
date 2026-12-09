// A Pi session's JSONL as a feed: read in chunks as the file grows, turned into a session
// (its calls, files, requests, tokens). Pure, so `node --test` covers it; nix joins it into the
// main.js of my-session-info and my-break-games (top-level `export` stripped), hence the `info` prefix.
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

export const ms = (t) => (typeof t === "number" ? t : t ? Date.parse(t) || null : null);

export function rel(path, cwd) {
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

// The same with the kind of what the arg names: a call's kind, "calls" for a list of them, "code"
// for a line of the code.
export function infoScriptCall(code, cwd) {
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
      // call-timing's marker: when the call began to run (after its approval), what a running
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
