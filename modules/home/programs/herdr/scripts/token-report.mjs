#!/usr/bin/env node
// Token spend of Pi sessions over the last N days, weighted in Opus-input equivalents with
// the weights of the former tokens-left estimate (output x5, cache write x2, cache read x0.05; Sonnet x0.6, Haiku x0.2).
// A diagnostic, nothing deployed reads it.
//
//   token-report.mjs [--days 7] [--by-thread] [--kind worker|orchestrator|judge|main|subagent]
//                    [--check] [--json] [--root ~/.pi/agent/sessions] [--targets token-targets.json]
//   token-report.mjs --write-targets <model.json>   regenerate token-targets.json from workerRule.measuredBy
//
// A session's role: the registry's judge by its name (judge-<card>, E15), the roles extension's
// entry when it has one, else its name (…orchestrator: the old repo orchestrators, no longer
// started, still in the history this measures)
// and first message (a brief that says "hc send t…" is an hc worker). A worker is grouped under
// its thread by the hc parent hc-session-label notes (hc-terminal entry), else by the terminal its
// brief reports to.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const TARGETS = path.join(here, "token-targets.json");

const modelWeight = (m = "") => (/haiku/i.test(m) ? 0.2 : /sonnet/i.test(m) ? 0.6 : 1);
export const weigh = (u, m) =>
	modelWeight(m) * ((u.input || 0) + 5 * (u.output || 0) + 2 * (u.cacheWrite || 0) + 0.05 * (u.cacheRead || 0));
// What the turn's context was: totalTokens is the turn's last request (pi-claude-code's
// advisor-context patch), where input + caches summed both requests of an advisor turn.
// A turn that failed before any request reads 0, and says nothing about the context.
const contextOf = (u) => u.totalTokens || (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0);
const at = (e) => (e.timestamp ? Date.parse(e.timestamp) : NaN);

const KINDS = { worker: "hc worker", orchestrator: "orchestrator", judge: "judge", main: "main chat", subagent: "subagent (persisted)" };

/** One session file, its requests inside [since, until). */
export function readSession(file, since, until = Infinity) {
	let name = null, persistedSub = false, firstUser = null, role = null, terminal = null, parent = null, parentSession = null;
	const s = { file, id: null, reqs: 0, w: 0, out: 0, cw: 0, cr: 0, firstCtx: null, maxCtx: 0, adv: 0, sub: 0, compactions: 0, model: null, tools: {} };
	for (const line of fs.readFileSync(file, "utf8").split("\n")) {
		if (!line) continue;
		let e;
		try { e = JSON.parse(line); } catch { continue; }
		const t = at(e);
		const inside = !(t < since) && !(t >= until);
		if (e.type === "session") { s.id = e.id; if (e.parentSession) persistedSub = true; }
		if (e.type === "session_info" && e.name) name = e.name;
		if (e.customType === "hc-terminal" && e.data) ({ terminal, parent, parentSession } = { terminal: e.data.terminal ?? null, parent: e.data.parent ?? null, parentSession: e.data.parentSession ?? null });
		if (e.customType === "role" && e.data?.name) role = e.data.name;
		if (e.type === "compaction" && inside) s.compactions++;
		if (e.customType === "claude-code-advisor" && inside) s.adv++;
		const m = e.message;
		if (!m) continue;
		if (m.role === "user" && firstUser === null) firstUser = JSON.stringify(m.content).slice(0, 3000);
		if (m.role !== "assistant" || !m.usage || !inside) continue;
		s.reqs++;
		s.w += weigh(m.usage, m.model);
		s.model = m.model;
		s.out += m.usage.output || 0;
		s.cw += m.usage.cacheWrite || 0;
		s.cr += m.usage.cacheRead || 0;
		const ctx = contextOf(m.usage);
		if (s.firstCtx === null && ctx > 0) s.firstCtx = ctx;
		s.maxCtx = Math.max(s.maxCtx, ctx);
		for (const c of m.content || [])
			if (c.type === "toolCall") {
				s.tools[c.name] = (s.tools[c.name] || 0) + 1;
				if (/^(Agent|SubagentWorkflow|get_subagent_result|steer_subagent)$/.test(c.name)) s.sub++;
			}
	}
	s.name = name || path.basename(file).slice(0, 19);
	s.terminal = terminal;
	const reportsTo = /hc send (t[0-9a-z]+)/.exec(firstUser || "")?.[1] ?? null;
	s.parent = parent ?? reportsTo;
	s.parentSession = parentSession;
	// The judge runs in the dispatcher's role: its name comes first, so it never counts as the dispatcher.
	s.kind = persistedSub
		? KINDS.subagent
		: /^judge-/.test(name || "")
			? KINDS.judge
			: role === "worker"
				? KINDS.worker
				: /orchestrator/.test(role || "") || /orchestrator/.test(name || "")
					? KINDS.orchestrator
					: /Report with hc send|hc send \$HC_TERMINAL_ID|hc send t[0-9a-z]+/.test(firstUser || "") || parent
						? KINDS.worker
						: KINDS.main;
	return s;
}

export function readSessions(root, since, until = Infinity) {
	const out = [];
	for (const d of fs.readdirSync(root)) {
		const dir = path.join(root, d);
		if (!fs.statSync(dir).isDirectory()) continue;
		for (const f of fs.readdirSync(dir)) {
			if (!f.endsWith(".jsonl")) continue;
			const file = path.join(dir, f);
			if (fs.statSync(file).mtimeMs < since) continue;
			const s = readSession(file, since, until);
			if (s.reqs) out.push(s);
		}
	}
	return out;
}

/** A live terminal's Pi session file, from the label hc-session-label sets on it. */
function liveSession(terminal) {
	try {
		return JSON.parse(execFileSync("hc", ["get", terminal, "--json"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] })).labels?.["pi.session"];
	} catch {
		return undefined;
	}
}

/** Workers under their thread: the parent's session when noted, else the terminal they report to
 * (resolved to its session while it lives). */
export function byThread(sessions, resolve = () => undefined) {
	const byFile = new Map(sessions.map((s) => [s.file, s]));
	const byTerminal = new Map(sessions.filter((s) => s.terminal).map((s) => [s.terminal, s]));
	const threads = new Map();
	for (const s of sessions) {
		if (s.kind !== KINDS.worker) continue;
		const owner =
			(s.parentSession && byFile.get(s.parentSession)) || (s.parent && (byTerminal.get(s.parent) || byFile.get(resolve(s.parent)))) || null;
		const key = owner ? owner.file : `hc ${s.parent ?? "?"}`;
		if (!threads.has(key)) threads.set(key, { name: owner ? owner.name : key, kind: owner?.kind ?? "?", own: owner?.w ?? null, adv: owner?.adv ?? 0, workers: [] });
		threads.get(key).workers.push(s);
	}
	return [...threads.values()].map((t) => ({ ...t, workersW: t.workers.reduce((a, w) => a + w.w, 0) }));
}

const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[a.length >> 1] : null; };

/** The targets of workerRule.measuredBy, each checked: [{name, target, actual, ok}]. */
export function checkTargets(sessions, targets, resolve) {
	const workers = sessions.filter((s) => s.kind === KINDS.worker);
	const total = sessions.reduce((a, s) => a + s.w, 0);
	const workersW = workers.reduce((a, s) => a + s.w, 0);
	const results = [];
	const add = (name, target, actual, ok) => results.push({ name, target, actual, ok });
	if (targets.workerFirstCtxMedianMax != null) {
		const m = median(workers.map((w) => w.firstCtx));
		add("median ctx first of workers", `≤ ${targets.workerFirstCtxMedianMax}`, m, m === null || m <= targets.workerFirstCtxMedianMax);
	}
	if (targets.workerMaxCtxMax != null)
		for (const w of workers) if (w.maxCtx > targets.workerMaxCtxMax) add(`ctx max of worker ${w.name}`, `≤ ${targets.workerMaxCtxMax}`, w.maxCtx, false);
	if (targets.workerAdvisorCalls != null)
		for (const w of workers) if (w.adv > targets.workerAdvisorCalls) add(`advisor calls of worker ${w.name}`, `= ${targets.workerAdvisorCalls}`, w.adv, false);
	if (targets.workerShareMax != null) {
		const share = total ? workersW / total : 0;
		add("hc worker share of the total", `≤ ${targets.workerShareMax}`, +share.toFixed(3), share <= targets.workerShareMax);
	}
	if (targets.threadWorkersShareMax != null)
		for (const t of byThread(sessions, resolve))
			if (t.own != null && t.workersW > targets.threadWorkersShareMax * t.own)
				add(`Σ workers of ${t.name}`, `≤ ${targets.threadWorkersShareMax} × ${Math.round(t.own)}`, Math.round(t.workersW), false);
	return results;
}

/** token-targets.json from workerRule.measuredBy's own words, so the numbers aren't copied by hand. */
export function targetsFrom(model) {
	const text = model.workerRule?.measuredBy;
	if (!text) throw new Error("model.json has no workerRule.measuredBy");
	const k = (re) => { const m = re.exec(text); if (!m) throw new Error(`measuredBy: no match for ${re}`); return Number(m[1]); };
	return {
		source: "threads/model.json workerRule.measuredBy",
		measuredBy: text,
		workerFirstCtxMedianMax: k(/ctx first[^≤]*≤ (\d+)k/) * 1000,
		workerMaxCtxMax: k(/ctx max[^≤]*≤ (\d+)k/) * 1000,
		workerAdvisorCalls: k(/adv = (\d+) pour les workers/),
		workerShareMax: k(/part « hc worker » ≤ (\d+) %/) / 100,
		threadWorkersShareMax: k(/Σ workers ≤ (\d+) %/) / 100,
	};
}

const M = (n) => (n / 1e6).toFixed(1) + "M";
const K = (n) => (n == null ? "-" : Math.round(n / 1e3) + "k");

function report(sessions, opts) {
	const lines = [];
	const total = sessions.reduce((a, s) => a + s.w, 0);
	const shown = opts.kind ? sessions.filter((s) => s.kind === KINDS[opts.kind]) : sessions;
	lines.push(`TOTAL weighted: ${M(total)} over ${opts.days} days${opts.kind ? `; ${KINDS[opts.kind]}: ${M(shown.reduce((a, s) => a + s.w, 0))}` : ""}`);
	const kinds = {};
	for (const s of sessions) {
		const r = (kinds[s.kind] ??= { sessions: 0, reqs: 0, w: 0, adv: 0, sub: 0 });
		r.sessions++; r.reqs += s.reqs; r.w += s.w; r.adv += s.adv; r.sub += s.sub;
	}
	for (const [k, r] of Object.entries(kinds).sort((a, b) => b[1].w - a[1].w))
		if (!opts.kind || k === KINDS[opts.kind])
			lines.push(`${k.padEnd(22)} sessions ${r.sessions} reqs ${r.reqs} weighted ${M(r.w)} ${total ? ((100 * r.w) / total).toFixed(0) : 0}% advisor ${r.adv} subagent-tool-calls ${r.sub}`);
	lines.push("", "Top sessions:");
	for (const s of [...shown].sort((a, b) => b.w - a.w).slice(0, 12))
		lines.push(`${s.kind.padEnd(20)} ${s.name.slice(0, 40).padEnd(40)} reqs ${s.reqs} w ${M(s.w)} out ${M(s.out)} cacheW ${M(s.cw)} cacheR ${M(s.cr)} ctx first/max ${K(s.firstCtx)}/${K(s.maxCtx)} adv ${s.adv} sub ${s.sub} compact ${s.compactions}`);
	if (opts.byThread) {
		lines.push("", "By thread (workers under their hc parent; adv = the thread's own advisor calls, followed, not a target):");
		for (const t of byThread(sessions, opts.resolve).sort((a, b) => b.workersW - a.workersW))
			lines.push(`${t.name.slice(0, 40).padEnd(40)} own ${t.own == null ? "-" : M(t.own)} adv ${t.adv} workers ${t.workers.length} Σ ${M(t.workersW)} ctx first median ${K(median(t.workers.map((w) => w.firstCtx)))} max ${K(Math.max(...t.workers.map((w) => w.maxCtx)))} worker adv ${t.workers.reduce((a, w) => a + w.adv, 0)}`);
	}
	const firsts = shown.map((s) => s.firstCtx);
	lines.push("", `First-request context (fixed overhead) median: ${K(median(firsts))}`);
	return lines.join("\n");
}

function parseArgs(argv) {
	const o = { days: 7, byThread: false, kind: null, check: false, json: false, root: path.join(process.env.HOME, ".pi/agent/sessions"), targets: TARGETS, writeTargets: null };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--days") o.days = Number(argv[++i]);
		else if (a === "--by-thread") o.byThread = true;
		else if (a === "--kind") { o.kind = argv[++i]; if (!KINDS[o.kind]) throw new Error(`--kind: one of ${Object.keys(KINDS).join(", ")}`); }
		else if (a === "--check") o.check = true;
		else if (a === "--json") o.json = true;
		else if (a === "--root") o.root = argv[++i];
		else if (a === "--targets") o.targets = argv[++i];
		else if (a === "--write-targets") o.writeTargets = argv[++i];
		else throw new Error(`unknown argument ${a}`);
	}
	return o;
}

export function main(argv, now = Date.now()) {
	const o = parseArgs(argv);
	if (o.writeTargets) {
		const t = targetsFrom(JSON.parse(fs.readFileSync(o.writeTargets, "utf8")));
		fs.writeFileSync(o.targets, JSON.stringify(t, null, "\t") + "\n");
		return { out: `wrote ${o.targets}`, code: 0 };
	}
	const sessions = readSessions(o.root, now - o.days * 864e5);
	if (o.json) return { out: JSON.stringify({ sessions, threads: byThread(sessions) }), code: 0 };
	const cache = new Map();
	o.resolve = (t) => (cache.has(t) ? cache.get(t) : (cache.set(t, liveSession(t)), cache.get(t)));
	let out = report(sessions, o);
	let code = 0;
	if (o.check) {
		const results = checkTargets(sessions, JSON.parse(fs.readFileSync(o.targets, "utf8")), o.resolve);
		out += "\n\nTargets (" + path.basename(o.targets) + "):\n" + results.map((r) => `${r.ok ? "ok  " : "FAIL"} ${r.name}: ${r.actual} (target ${r.target})`).join("\n");
		if (results.some((r) => !r.ok)) code = 1;
	}
	return { out, code };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const { out, code } = main(process.argv.slice(2));
		console.log(out);
		process.exitCode = code;
	} catch (e) {
		console.error(`token-report: ${e.message}`);
		process.exitCode = 2;
	}
}
