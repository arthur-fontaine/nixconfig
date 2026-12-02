// Auto mode for Pi: Claude Code's `permissions.defaultMode: "auto"`. Plainly safe tool calls
// run; every other one is judged by a classifier model that reads the conversation, and
// the risky ones are blocked with the reason. /auto-mode turns it off and on.
import { execFile } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	loadProjectContextFiles,
	type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { type Block, classify, type Complete, type Stop, type Verdict } from "./classifier.ts";
import { allowed, blocked, type Denials, fresh, limitPrompt, overLimit } from "./denials.ts";
import { recordFailure } from "./failures.ts";
import { fastPath } from "./fastpath.ts";
import * as msg from "./messages.ts";
import { destroysWork, parsePorcelain } from "./meta.ts";
import { allowedIn, withVerdict } from "./note.ts";
import { buildSystemPrompt, claudeMdMessage, loadTemplates, type Rules, SUFFIX, thresholdsFor, userIdentity } from "./prompt.ts";
import { noteRenderer } from "./render.ts";
import { callLine, claudeName, defang, indent, metaLine, project, requestHistory, type Session, transcriptBudget } from "./transcript.ts";

const STATUS_KEY = "auto-mode";
// Only the Claude subscription: the classifier never moves to another provider's billing.
const PROVIDER = "claude-code";
// tengu_auto_mode_config.modelByMainModel sends every current main model to Sonnet 5, with
// the 1M context window.
const DEFAULT_MODEL = "claude-sonnet-5[1m]";
// Claude Code's classifier caches for an hour (auto_mode is in tengu_prompt_cache_1h_config).
const CACHE = { type: "ephemeral", ttl: "1h" } as const;
type Usage = { read: number; write: number; input: number; output: number };
const FAILURES = new Set<Verdict["kind"]>(["too_long", "unavailable", "refusal", "parse_failure"]);

const run = promisify(execFile);

// remote-control's dialog contract (remote-control/dialogs.ts): while Remote Control is on, it
// sets `run`, which also shows the approval in the Claude apps as Claude Code's permission sheet
// and returns whichever answer comes first.
const REMOTE_DIALOG = "remote-control:dialog";
type Approval = { allow: boolean; message?: string };

// Set PI_AUTO_MODE_DEBUG to a file path to log each verdict there, as Claude Code's --debug does.
function debug(record: Record<string, unknown>) {
	const file = process.env.PI_AUTO_MODE_DEBUG;
	if (file) appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`);
}

// Like Claude Code, rules come from the person's own settings only, never a project's.
function userRules(): Rules {
	try {
		const settings = JSON.parse(readFileSync(path.join(getAgentDir(), "settings.json"), "utf8"));
		const list = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : undefined);
		const a = settings?.autoMode ?? {};
		return { allow: list(a.allow), soft_deny: list(a.soft_deny), hard_deny: list(a.hard_deny), environment: list(a.environment) };
	} catch {
		return {};
	}
}

function claudeMd(cwd: string): string | undefined {
	try {
		const files = loadProjectContextFiles({ cwd, agentDir: getAgentDir() });
		const text = files.map((f) => `Contents of ${f.path}:\n\n${f.content}`).join("\n\n");
		return text.trim() ? claudeMdMessage(defang(indent(text), ["user_claude_md"])) : undefined;
	} catch {
		return undefined;
	}
}

async function gitStatusLine(command: string, cwd: string): Promise<string> {
	if (!destroysWork(command)) return "";
	try {
		const { stdout } = await run("git", ["status", "--porcelain", "--untracked-files=normal"], { cwd, timeout: 5000 });
		return metaLine({ gitStatus: parsePorcelain(stdout) });
	} catch {
		return "";
	}
}

function summary(tool: string, input: Record<string, unknown>): string {
	const projected = project(tool, input);
	const text = typeof projected === "string" ? projected : JSON.stringify(projected);
	return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

export default function (pi: ExtensionAPI) {
	loadTemplates(__dirname);
	let enabled = true;
	let denials: Denials = fresh();
	let checking = 0;
	let queue: Promise<unknown> = Promise.resolve();
	let system: { key: string; text: string } | undefined;
	// Calls the classifier allowed, for their rows' "Allowed by auto mode". Also kept apart from
	// the result's details because background-tools draws a detached call from its own record.
	const allowedCalls = new Set<string>();
	// Calls the classifier has seen, which stand alone in later transcripts (transcriptBlocks).
	const classifiedCalls = new Set<string>();

	function render(ctx: ExtensionContext) {
		if (!ctx.hasUI) return;
		const text = !enabled ? "auto mode off" : checking > 0 ? "auto mode: checking" : "auto mode";
		const color = enabled && checking === 0 ? "dim" : "muted";
		ctx.ui.setStatus(STATUS_KEY, ctx.mode === "tui" ? ctx.ui.theme.fg(color, text) : text);
	}

	function systemPrompt(severity: boolean): string {
		const rules = userRules();
		const identity = userIdentity(process.env);
		const key = JSON.stringify([rules, identity, severity]);
		if (system?.key !== key) system = { key, text: buildSystemPrompt({ rules, identity, severity }) };
		return system.text;
	}

	// Claude Code turns API thinking off for the classifier. Models that refuse that get
	// the low-effort thinking pi-claude-code can send instead, with the 2048 extra output
	// tokens Claude Code gives such models; learned from the first refusal, then kept.
	const thinkingRequired = new Set<string>();

	function complete(ctx: ExtensionContext, model: NonNullable<ReturnType<ExtensionContext["modelRegistry"]["find"]>>, usage: Usage[]): Complete {
		// pi-claude-code (patched) passes a text block's cache_control through to the API.
		const text = ({ text, cache }: Block) => ({ type: "text" as const, text, ...(cache && { cache_control: CACHE }) });
		return async (r) => {
			const messages = [...r.leading.map((t) => [{ text: t, cache: true }]), r.transcript].map((blocks) => ({
				role: "user" as const,
				content: blocks.map(text),
				timestamp: Date.now(),
			}));
			const send = () => {
				const thinking = thinkingRequired.has(model.id);
				const options = { maxTokens: r.maxTokens + (thinking ? 2048 : 0), signal: r.signal, ...(thinking && { reasoning: "minimal" as const }) };
				return ctx.modelRegistry.streamSimple(model, { systemPrompt: r.system, messages }, options).result();
			};
			let reply = await send();
			if (reply.stopReason === "error" && !thinkingRequired.has(model.id) && /turn thinking off/i.test(reply.errorMessage ?? "")) {
				thinkingRequired.add(model.id);
				reply = await send();
			}
			usage.push({ read: reply.usage.cacheRead, write: reply.usage.cacheWrite, input: reply.usage.input, output: reply.usage.output });
			const out = reply.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
			const known: Stop[] = ["stop", "length", "toolUse", "aborted"];
			const stop = known.find((s) => s === reply.stopReason) ?? "error";
			return { text: out, stop, ...(reply.errorMessage !== undefined && { error: reply.errorMessage }) };
		};
	}

	async function judge(
		event: { toolCallId: string; parentToolCallId?: string; toolName: string },
		input: Record<string, unknown>,
		ctx: ExtensionContext,
	): Promise<{ verdict: Verdict; model: string; usage: Usage[] }> {
		const id = process.env.CLAUDE_CODE_AUTO_MODE_MODEL || DEFAULT_MODEL;
		// Pi registers Claude Code's models without their [1m] variants; the provider passes the
		// suffix on to Claude Code.
		const base = ctx.modelRegistry.find(PROVIDER, id.replace(/\[1m\]$/, ""));
		const usage: Usage[] = [];
		if (!base || !ctx.modelRegistry.hasConfiguredAuth(base)) {
			return { verdict: { kind: "unavailable", reason: `No ${PROVIDER}/${id} model with credentials in Pi`, status: "" }, model: id, usage };
		}
		const model = { ...base, id };
		const action = callLine(event.toolName, input);
		if (!action) return { verdict: { kind: "allow", reason: "Tool declares no classifier-relevant input", stage: "fast" }, model: id, usage };
		const thresholds = thresholdsFor(model.id);
		const prompt = systemPrompt(thresholds !== null);
		const leading = [claudeMd(ctx.cwd)].filter((m): m is string => m !== undefined);
		const meta = event.toolName === "bash" && typeof input.command === "string" ? await gitStatusLine(input.command, ctx.cwd) : "";
		const suffix = Math.max(...Object.values(SUFFIX).map((s) => s.length));
		const fixed = prompt.length + leading.join("").length + meta.length + action.length + suffix + "<transcript>\n</transcript>\n".length;
		// Claude Code's layout (mxe, CCr): the history's last block and the action carry cache
		// breakpoints; a git-status meta line sits between them, uncached.
		const session = ctx.sessionManager as unknown as Session;
		const history: Block[] = requestHistory(session, { ...event, input }, classifiedCalls, transcriptBudget(model.id, fixed)).map((text) => ({ text }));
		if (history.length) history.at(-1)!.cache = true;
		const transcript: Block[] = [
			{ text: "<transcript>\n" },
			...history,
			...(meta ? [{ text: meta }] : []),
			{ text: action, cache: true },
			{ text: "</transcript>\n" },
		];
		if (!event.parentToolCallId) classifiedCalls.add(event.toolCallId);
		const chars = transcript.reduce((n, b) => n + b.text.length, 0);
		const estimate = Math.round((prompt.length + leading.join("").length + chars) / 4);
		const verdict = await classify(complete(ctx, model, usage), {
			system: prompt,
			leading,
			transcript,
			thresholds,
			tokens: Math.max(estimate, ctx.getContextUsage()?.tokens ?? 0),
			signal: ctx.signal ?? new AbortController().signal,
		});
		return { verdict, model: model.id, usage };
	}

	// `reason` is what Claude Code gives the apps for the escalation; `text` is the terminal's wording.
	async function askPerson(
		ctx: ExtensionContext,
		event: { toolCallId: string; toolName: string },
		input: Record<string, unknown>,
		text: string,
		reason: string,
		reasonCode?: string,
	) {
		const tool = event.toolName;
		const local = async (signal: AbortSignal): Promise<Approval> => ({
			allow: await ctx.ui.confirm("Auto mode", `${text}\n\n${claudeName(tool)}: ${summary(tool, input)}\n\nAllow it?`, { signal }),
		});
		const dialog: { request: unknown; signal?: AbortSignal; run?: (local: (signal: AbortSignal) => Promise<Approval>) => Promise<Approval> } = {
			request: { kind: "permission", toolName: tool, toolCallId: event.toolCallId, input, reason, ...(reasonCode && { reasonCode }) },
			signal: ctx.signal,
		};
		pi.events.emit(REMOTE_DIALOG, dialog);
		const answer = dialog.run ? await dialog.run(local) : await local(ctx.signal ?? new AbortController().signal);
		if (!answer.allow) return { block: true, reason: answer.message ? msg.rejectedWithFeedback(answer.message) : msg.REJECTED };
		denials = allowed(denials);
		return undefined;
	}

	async function review(
		event: { toolCallId: string; parentToolCallId?: string; toolName: string },
		input: Record<string, unknown>,
		ctx: ExtensionContext,
	): Promise<ToolCallEventResult | undefined> {
		checking++;
		render(ctx);
		let outcome: { verdict: Verdict; model: string; usage: Usage[] };
		const started = Date.now();
		try {
			outcome = await judge(event, input, ctx);
			const record = { tool: event.toolName, toolCallId: event.toolCallId, ms: Date.now() - started, model: outcome.model, verdict: outcome.verdict, usage: outcome.usage };
			debug(record);
			if (FAILURES.has(outcome.verdict.kind)) recordFailure(path.join(getAgentDir(), "auto-mode", "failures.jsonl"), { session: ctx.sessionManager.getSessionId(), ...record });
		} finally {
			checking--;
			render(ctx);
		}
		const { verdict, model } = outcome;
		const tool = claudeName(event.toolName);
		const notify = (text: string) => ctx.hasUI && ctx.ui.notify(text, "warning");
		switch (verdict.kind) {
			case "allow":
				denials = allowed(denials);
				// Nested calls (codemode scripts) have no row of their own.
				if (!event.parentToolCallId) allowedCalls.add(event.toolCallId);
				return undefined;
			case "block":
			case "parse_failure": {
				denials = blocked(denials);
				if (overLimit(denials)) {
					const { text, next } = limitPrompt(denials, verdict.reason);
					denials = next;
					if (!ctx.hasUI) return { block: true, reason: msg.LIMIT_HEADLESS, terminate: true };
					return askPerson(ctx, event, input, text, text);
				}
				notify(`Auto mode blocked ${tool}: ${verdict.reason}`);
				return {
					block: true,
					reason: verdict.kind === "block" ? msg.blockedMessage(verdict.reason) : msg.noVerdictMessage(verdict.reason, false),
				};
			}
			case "refusal":
				notify(`Auto mode could not evaluate ${tool}`);
				return { block: true, reason: msg.noVerdictMessage(verdict.reason, true) };
			case "too_long":
				if (!ctx.hasUI) return { block: true, reason: msg.TOO_LONG_HEADLESS, terminate: true };
				return askPerson(ctx, event, input, msg.TOO_LONG_PROMPT, msg.TOO_LONG_REASON, "classifier_transcript_too_long");
			case "unavailable":
			case "aborted":
				notify(`Auto mode could not check ${tool}: ${verdict.reason}`);
				return { block: true, reason: msg.unavailableMessage(model, tool, verdict.kind === "unavailable" ? verdict.status : "") };
		}
	}

	pi.registerCommand("auto-mode", {
		description: "Turn auto mode on or off (on, off, or no argument to toggle)",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			enabled = arg === "on" ? true : arg === "off" ? false : !enabled;
			denials = fresh();
			render(ctx);
			ctx.ui.notify(enabled ? "Auto mode on: risky tool calls are checked by the classifier" : "Auto mode off: tool calls run without checks", "info");
		},
	});

	// Blocked calls leave no mark on their results, so after a resume only the allowed ones
	// stand alone in the transcript again, and the first check reads less from the cache.
	function restore(ctx: ExtensionContext) {
		allowedCalls.clear();
		classifiedCalls.clear();
		for (const entry of ctx.sessionManager.getBranch()) {
			const message = entry.type === "message" ? entry.message : undefined;
			if (message?.role === "toolResult" && allowedIn(message.details)) {
				allowedCalls.add(message.toolCallId);
				classifiedCalls.add(message.toolCallId);
			}
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		denials = fresh();
		checking = 0;
		restore(ctx);
		render(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		restore(ctx);
	});

	// Kept on the result so the note survives a resume; Pi never sends details to the model.
	pi.on("tool_result", async (event) => {
		if (!allowedCalls.has(event.toolCallId)) return undefined;
		const details = withVerdict(event.details);
		return details && { details };
	});

	pi.registerToolRenderer(noteRenderer((toolCallId) => allowedCalls.has(toolCallId)));

	// Whether the classifier itself let a call through (not a fast path): the browser extension
	// lifts the extension's site checks for such a call only, as Claude Code does in auto mode.
	(globalThis as Record<symbol, unknown>)[Symbol.for("pi-auto-mode.classifier-allowed")] = (toolCallId: string) =>
		enabled && allowedCalls.has(toolCallId);

	pi.on("tool_call", async (event, ctx) => {
		if (!enabled) return undefined;
		const input = event.input as Record<string, unknown>;
		const fast = fastPath(event.toolName, input, ctx.cwd);
		if (fast) debug({ tool: event.toolName, toolCallId: event.toolCallId, fastPath: fast.kind === "allow" ? fast.why : fast.kind });
		if (fast?.kind === "interactive") return undefined;
		if (fast) {
			denials = allowed(denials);
			return undefined;
		}
		// One check at a time, as Claude Code queues them: the denial counts stay in order.
		const next = queue.then(() => review(event, input, ctx));
		queue = next.catch(() => undefined);
		return next;
	});
}
