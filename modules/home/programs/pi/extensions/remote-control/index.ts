// Remote Control for Pi: makes a Pi session show up in claude.ai/code and the
// Claude apps like `claude --remote-control` does, so it can be followed and
// steered from there. Start it with /remote-control or `pi --remote-control`.
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Type } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	archiveSession,
	bridge,
	type CodeSession,
	createSession,
	type Credentials,
	downloadFile,
	HttpError,
	type InboundEvent,
	loadCredentials,
	MAX_UPLOAD_BYTES,
	renameSession,
	untrustedDevice,
	uploadFile,
	Worker,
} from "../_shared/claude-api.ts";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { claudeToolUse, claudeToolUseResult, isImageFile, mimeType } from "./claude-tools.ts";
import {
	askDetails,
	canAsk,
	choiceAnswer,
	choiceLocalResponse,
	choicePrompt,
	DIALOG,
	type DialogEvent,
	firstAnswer,
	NO_ANSWER,
	permissionAnswer,
	permissionLocalResponse,
	permissionPrompt,
	type Prompt,
} from "./dialogs.ts";
import { sendNow, type Waiting, waitingLines } from "./waiting.ts";

// The worker version claude.ai sees; it gates features on it like on a real Claude Code.
const CLAUDE_CODE_VERSION = "2.1.314";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const MAX_TOOL_RESULT_CHARS = 30_000;
const STATUS_KEY = "remote-control";
const WAITING_KEY = "remote-control-waiting";

// Set PI_REMOTE_CONTROL_DEBUG to a file path to log the bridge's lifecycle there.
function debug(message: string) {
	const file = process.env.PI_REMOTE_CONTROL_DEBUG;
	if (file) appendFileSync(file, `${new Date().toISOString()} ${message}\n`);
}

// @juicesharp/rpiv-ask-user-question's event contract, for answering its
// questionnaires from the apps.
const ASK_PROMPT = "rpiv:ask-user:prompt";
const ASK_BLOCKED = "rpiv:ask-user:blocked";
const ASK_ANSWER = "rpiv:ask-user:answer";
const ASK_ANSWER_RESULT = "rpiv:ask-user:answer-result";

interface AskQuestion {
	question: string;
	header: string;
	multiSelect: boolean;
	options: { label: string; description: string }[];
}

// Claude Code's AskUserQuestion answers (`answers: {question: label | labels | text}`)
// as the package's answer entries.
function toAnswerEntries(questions: AskQuestion[], answers: Record<string, unknown>) {
	const indexOf = (q: AskQuestion, label: string) => q.options.findIndex((o) => o.label === label.trim());
	return questions.map((q, questionIndex) => {
		const value = answers[q.question];
		const given = (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(String);
		if (!q.multiSelect) {
			const i = given.length === 1 ? indexOf(q, given[0]!) : -1;
			return i >= 0 ? { questionIndex, optionIndexes: [i] } : { questionIndex, text: given.join(", ") };
		}
		// Multi-select answers can come as one comma-separated string.
		const parts = given.flatMap((v) => (indexOf(q, v) >= 0 ? [v] : v.split(/,\s*/)));
		const optionIndexes = [...new Set(parts.map((p) => indexOf(q, p)).filter((i) => i >= 0))];
		const text = parts.filter((p) => indexOf(q, p) < 0 && p.trim()).join(", ");
		return { questionIndex, optionIndexes, ...(text && { text }) };
	});
}

// A prompt waiting in the apps: a questionnaire, a tool approval or a choice.
interface Pending {
	request: unknown;
	details: Record<string, unknown>;
	// The questionnaire's tool call, for ask_user_question's prompts.
	toolCallId?: string;
	// The apps' control_response.
	answered(response: any): void;
	// Taken back from Pi's side: dismissed by the apps' Stop, or not (Remote Control stopped). Unset
	// for questionnaires, which the package closes itself.
	gone?(dismissed: boolean): void;
}

type Content = string | ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];

function toClaudeBlocks(content: Content): any[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	return content.map((c) =>
		c.type === "text" ? { type: "text", text: c.text } : { type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } },
	);
}

function fromClaudeContent(content: unknown): Content {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const out: Exclude<Content, string> = [];
	for (const block of content) {
		if (block?.type === "text" && typeof block.text === "string") out.push({ type: "text", text: block.text });
		else if (block?.type === "image" && block.source?.type === "base64") out.push({ type: "image", data: block.source.data, mimeType: block.source.media_type });
	}
	return out;
}

// The text of a message, for matching Pi's copy of a remote message against what
// arrived. Pi adds "[Image …]" notes to messages with images, so those are left out.
function textOf(content: Content) {
	const texts = typeof content === "string" ? [content] : content.flatMap((c) => (c.type === "text" ? [c.text] : []));
	return texts
		.join("\n")
		.split("\n")
		.filter((line) => !/^\[Image[ :]/.test(line.trim()))
		.join("\n")
		.trim();
}

// The apps' file route serves attachments as application/octet-stream.
function imageType(data: Buffer, fallback: string) {
	if (data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
	if (data.subarray(0, 4).toString("hex") === "89504e47") return "image/png";
	if (data.subarray(0, 4).toString("ascii") === "GIF8") return "image/gif";
	if (data.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
	return fallback.startsWith("image/") ? fallback : "image/jpeg";
}

// What a Pi session keeps of its remote session when Pi quits without archiving it,
// so resuming the Pi session reattaches to the same conversation in the apps.
const SAVED = "remote-control";
interface Saved {
	sessionId: string;
	archived?: boolean;
	// The last controller event read, and the last Pi entry posted, at quit.
	sequenceNum?: number;
	mirrored?: string;
}

function savedRemote(ctx: ExtensionContext): Saved | undefined {
	const entries = ctx.sessionManager.getEntries();
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry: any = entries[i];
		if (entry.type === "custom" && entry.customType === SAVED) return entry.data?.archived ? undefined : entry.data;
	}
	return undefined;
}

function truncate(text: string) {
	return text.length <= MAX_TOOL_RESULT_CHARS ? text : `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n… (${text.length - MAX_TOOL_RESULT_CHARS} more characters in Pi)`;
}

class RemoteControl {
	private worker!: Worker;
	private session!: CodeSession;
	// Kept for shutdown, which must not wait on the Keychain.
	private creds!: Credentials;
	private readonly stopped = new AbortController();
	private streamAbort?: AbortController;
	private lastSequenceNum = 0;
	private heartbeatTimer?: NodeJS.Timeout;
	private regrantTimer?: NodeJS.Timeout;
	private outbox: unknown[] = [];
	private flushing?: Promise<void>;
	// Controller messages wait here, not in Pi's own queue, so the apps can still cancel them.
	private queue: Waiting<Content>[] = [];
	private processingIds: string[] = [];
	// Pi refuses a prompt, steer included, during a manual compaction; what comes meanwhile waits for its end.
	private compacting = false;
	// Prompts put to the apps, by control request id.
	private prompts = new Map<string, Pending>();
	private remoteTexts: string[] = [];
	private run?: { startedAt: number; turns: number; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; lastText: string; error?: string };

	constructor(
		private readonly pi: ExtensionAPI,
		private ctx: ExtensionContext,
	) {}

	private async credentials() {
		this.creds = await loadCredentials();
		return this.creds;
	}

	get url() {
		return this.session.url;
	}

	private title(name = this.pi.getSessionName()) {
		return name ?? `Pi · ${path.basename(this.ctx.cwd)}`;
	}

	async start() {
		const creds = await this.credentials();
		const title = this.title();
		const resumed = await this.reattach(creds);
		if (!resumed) {
			this.session = await createSession(creds, title, this.ctx.cwd, this.ctx.model?.id);
			try {
				await this.attach(creds);
			} catch (e) {
				await archiveSession(creds, this.session.id).catch(() => {});
				throw e;
			}
		}
		this.send(this.initEvent());
		this.backfill(resumed?.mirrored);
		this.scheduleHeartbeat(20);
		this.scheduleRegrant();
		// Started mid-run (/remote-control runs at once): no agent_start comes for this run, and
		// without one its messages from the apps would wait for its end instead of steering it.
		// The signal is set only while the agent runs (not during a compaction with no run), so
		// an agent_settled follows.
		if (this.ctx.signal) this.runStarted();
		void this.readLoop();
		this.setStatus("on");
		// Renamed while the session was being created, or since the session was left.
		if (resumed || this.title() !== title) await this.rename(this.pi.getSessionName());
	}

	private async attach(creds: Credentials) {
		this.worker = new Worker(this.session.id, await bridge(creds, this.session.id));
		await this.worker.setState({ worker_status: this.ctx.isIdle() ? "idle" : "running", requires_action_details: null, external_metadata: this.metadata() });
		await this.worker.heartbeat();
	}

	// The remote session this Pi session left open, when its transcript still lines up:
	// after /tree to another branch, the apps would show the wrong conversation.
	private async reattach(creds: Credentials): Promise<Saved | undefined> {
		const saved = savedRemote(this.ctx);
		if (!saved?.mirrored || !this.ctx.sessionManager.getBranch().some((entry) => entry.id === saved.mirrored)) return undefined;
		this.session = { id: saved.sessionId, url: `https://claude.ai/code/${saved.sessionId}` };
		try {
			await this.attach(creds);
		} catch (e) {
			debug(`reattach ${saved.sessionId} failed: ${e instanceof Error ? e.message : e}`);
			// Without a device token a new session would be refused too, and left open (archiving
			// is refused the same way). With one, the old session may predate Trusted Devices,
			// which the service refuses for good on an enrolled Mac too: a new one connects.
			if (untrustedDevice(e) && !creds.trustedDeviceToken) throw e;
			return undefined;
		}
		this.lastSequenceNum = saved.sequenceNum ?? 0;
		debug(`reattached ${saved.sessionId} from event ${this.lastSequenceNum}`);
		return saved;
	}

	async rename(name: string | undefined) {
		if (!this.session || this.stopped.signal.aborted) return;
		await renameSession(await this.credentials(), this.session.id, this.title(name));
		debug(`renamed to ${this.title(name)}`);
	}

	async stop({ archive = true } = {}) {
		if (this.stopped.signal.aborted) return;
		this.stopped.abort();
		this.streamAbort?.abort();
		clearTimeout(this.heartbeatTimer);
		clearTimeout(this.regrantTimer);
		this.setStatus(undefined);
		this.queue = [];
		this.showWaiting();
		debug(`stop ${this.session?.id}`);
		if (!this.session) return;
		// The apps' sheets go; Pi's own dialogs stay up and decide.
		for (const [requestId, prompt] of this.prompts) {
			this.prompts.delete(requestId);
			this.send({ type: "control_cancel_request", ...this.base(), request_id: requestId });
			prompt.gone?.(false);
		}
		if (!archive) {
			this.pi.appendEntry<Saved>(SAVED, { sessionId: this.session.id, sequenceNum: this.lastSequenceNum, mirrored: this.ctx.sessionManager.getLeafId() ?? undefined });
			// What's still queued, so the apps have the whole conversation; bounded, as Pi is exiting.
			await Promise.race([this.flushing, sleep(3000)]);
			debug("stopped: kept");
			return;
		}
		this.pi.appendEntry<Saved>(SAVED, { sessionId: this.session.id, archived: true });
		// Archive right away, skipping the outbox: Pi may exit soon after this handler starts.
		const archived = await Promise.allSettled([archiveSession(this.creds, this.session.id)]);
		debug(`stopped: ${archived[0].status === "rejected" ? String(archived[0].reason) : "archived"}`);
	}

	setContext(ctx: ExtensionContext) {
		this.ctx = ctx;
	}

	// ---- outbound transcript ----

	private base() {
		return { uuid: randomUUID(), session_id: this.session.id };
	}

	private effort() {
		const level = this.pi.getThinkingLevel();
		return (EFFORTS as readonly string[]).includes(level) ? level : undefined;
	}

	private metadata() {
		return { model: this.ctx.model?.id ?? null, effort_level: this.effort() ?? null, ...this.pendingMetadata(), task_summary: null };
	}

	// As Claude Code lists what waits on the person: the latest prompt, then the others.
	private pendingMetadata() {
		const details = [...this.prompts.values()].map((p) => p.details).reverse();
		return { pending_action: details[0] ?? null, pending_actions: details.length > 0 ? details : null };
	}

	private initEvent() {
		return {
			type: "system",
			subtype: "init",
			...this.base(),
			cwd: this.ctx.cwd,
			model: this.ctx.model?.id ?? "unknown",
			effort: this.effort(),
			// Pi runs tools without asking, which is what this mode means to the apps.
			permissionMode: "bypassPermissions",
			tools: this.pi.getActiveTools(),
			mcp_servers: [],
			slash_commands: ["compact"],
			claude_code_version: CLAUDE_CODE_VERSION,
			apiKeySource: "none",
			output_style: "normal",
			capabilities: ["interrupt_send_now_v1"],
		};
	}

	// True for a user message that came from the remote client, which already has it in its event log.
	consumeRemote(content: Content) {
		const i = this.remoteTexts.indexOf(textOf(content));
		if (i < 0) return false;
		this.remoteTexts.splice(i, 1);
		return true;
	}

	userEvent(content: Content) {
		this.send({ type: "user", ...this.base(), parent_tool_use_id: null, message: { role: "user", content: toClaudeBlocks(content) } });
	}

	assistantEvent(message: any) {
		const content: any[] = [];
		for (const block of message.content ?? []) {
			if (block.type === "text" && block.text) content.push({ type: "text", text: block.text });
			else if (block.type === "thinking" && block.thinking && !block.redacted) content.push({ type: "thinking", thinking: block.thinking, signature: "" });
			else if (block.type === "toolCall") content.push({ type: "tool_use", id: block.id, ...claudeToolUse(block.name, block.arguments ?? {}) });
		}
		// An interrupted turn ends on an abort error; the result says so instead.
		const interrupted = message.stopReason === "aborted" || this.ctx.signal?.aborted === true;
		if (message.errorMessage && !interrupted) content.push({ type: "text", text: `Error: ${message.errorMessage}` });
		if (content.length === 0) return;
		const usage = message.usage ?? {};
		this.send({
			type: "assistant",
			...this.base(),
			parent_tool_use_id: null,
			message: {
				id: message.responseId ?? `msg_${randomUUID().replace(/-/g, "")}`,
				type: "message",
				role: "assistant",
				model: message.model,
				content,
				stop_reason: message.stopReason === "toolUse" ? "tool_use" : message.stopReason === "length" ? "max_tokens" : "end_turn",
				stop_sequence: null,
				usage: {
					input_tokens: usage.input ?? 0,
					output_tokens: usage.output ?? 0,
					cache_read_input_tokens: usage.cacheRead ?? 0,
					cache_creation_input_tokens: usage.cacheWrite ?? 0,
				},
			},
		});
		if (this.run) {
			this.run.turns++;
			this.run.input += usage.input ?? 0;
			this.run.output += usage.output ?? 0;
			this.run.cacheRead += usage.cacheRead ?? 0;
			this.run.cacheWrite += usage.cacheWrite ?? 0;
			this.run.cost += usage.cost?.total ?? 0;
			const text = content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
			if (text) this.run.lastText = text;
			if (message.errorMessage && !interrupted) this.run.error = message.errorMessage;
		}
	}

	toolResultEvent(message: any) {
		const content = (message.content ?? []).map((c: any) =>
			c.type === "text" ? { type: "text", text: truncate(c.text) } : { type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } },
		);
		this.send({
			type: "user",
			...this.base(),
			parent_tool_use_id: null,
			message: { role: "user", content: [{ type: "tool_result", tool_use_id: message.toolCallId, content, is_error: message.isError === true }] },
			...withToolUseResult(claudeToolUseResult(message.toolName, message.content ?? [], message.details)),
		});
	}

	// SendUserFile: uploads the files where the apps fetch them, and returns what
	// its tool_use_result carries (the apps draw a card per attachment).
	async sendFiles(files: string[], cwd: string) {
		const attachments = [];
		for (const file of files) {
			const full = path.resolve(cwd, file.replace(/^~(?=\/|$)/, os.homedir()));
			const media_type = mimeType(full);
			const base = { path: full, isImage: isImageFile(full), media_type };
			try {
				const { size } = await stat(full);
				if (size > MAX_UPLOAD_BYTES) {
					attachments.push({ ...base, size, upload_error: `${(size / 1048576).toFixed(1)} MiB exceeds the 30 MiB upload limit` });
					continue;
				}
				const file_uuid = await uploadFile(await this.credentials(), path.basename(full), media_type, await readFile(full));
				attachments.push({ ...base, size, file_uuid });
			} catch (e) {
				attachments.push({ ...base, size: 0, upload_error: e instanceof Error ? e.message : String(e) });
			}
		}
		return attachments;
	}

	// Replays the conversation so far, so a session started mid-way isn't blank on the phone;
	// on a reattached session, only what came after the entry it had.
	private backfill(after?: string) {
		const branch = this.ctx.sessionManager.getBranch();
		const from = after === undefined ? 0 : branch.findIndex((entry) => entry.id === after) + 1;
		for (const entry of branch.slice(from)) {
			if (entry.type !== "message") continue;
			const message: any = entry.message;
			if (message.role === "user") this.userEvent(message.content);
			else if (message.role === "assistant") this.assistantEvent(message);
			else if (message.role === "toolResult") this.toolResultEvent(message);
		}
	}

	runStarted() {
		if (this.run) return;
		this.run = { startedAt: Date.now(), turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, lastText: "" };
		this.reportState();
	}

	runSettled(aborted: boolean) {
		const run = this.run;
		this.run = undefined;
		if (!run) return;
		// What Claude Code adds to the transcript when a turn is stopped.
		if (aborted) this.userEvent("[Request interrupted by user]");
		const durationMs = Date.now() - run.startedAt;
		const failed = aborted || run.error !== undefined;
		this.send({
			type: "result",
			...this.base(),
			subtype: failed ? "error_during_execution" : "success",
			is_error: failed,
			num_turns: run.turns,
			duration_ms: durationMs,
			duration_api_ms: durationMs,
			result: run.lastText,
			stop_reason: aborted ? "aborted" : "end_turn",
			total_cost_usd: run.cost,
			usage: { input_tokens: run.input, output_tokens: run.output, cache_read_input_tokens: run.cacheRead, cache_creation_input_tokens: run.cacheWrite },
		});
		this.reportState();
		if (this.processingIds.length > 0) {
			this.ack(this.processingIds, "processed");
			this.processingIds = [];
		}
		setTimeout(() => this.deliverNext(), 0);
	}

	// Hands the next queued controller message to Pi once it is idle. Its
	// `processing` receipt tells the apps it left the queue and can no longer be cancelled.
	private deliverNext() {
		// A prompt waiting before a turn (auto-compact's offer) still holds the message before; Pi
		// counts as idle meanwhile.
		if (this.stopped.signal.aborted || this.queue.length === 0 || this.run || this.prompts.size > 0) return;
		if (!this.ctx.isIdle()) {
			setTimeout(() => this.deliverNext(), 250);
			return;
		}
		const next = this.queue.shift()!;
		this.showWaiting();
		this.remoteTexts.push(textOf(next.content));
		this.processingIds.push(next.eventId);
		this.ack([next.eventId], "processing");
		this.pi.sendUserMessage(next.content);
	}

	settingsChanged() {
		this.send(this.initEvent());
		this.worker.setState({ external_metadata: this.metadata() }).catch(() => {});
	}

	// Claude Code's worker state: requires_action with the latest prompt's details while any
	// waits, else running or idle. Chained so an older state never lands last.
	private states: Promise<unknown> = Promise.resolve();
	private reportState(promptsChanged = false) {
		const details = [...this.prompts.values()].at(-1)?.details;
		const state = {
			worker_status: details ? "requires_action" : this.run ? "running" : "idle",
			requires_action_details: details ?? null,
			...(promptsChanged && { external_metadata: this.pendingMetadata() }),
		} as const;
		this.states = this.states.then(() => this.worker.setState(state)).catch(() => {});
	}

	// Chained so a message's `received` never lands after its `processing`.
	private acks: Promise<unknown> = Promise.resolve();
	private ack(ids: string[], status: "received" | "processing" | "processed") {
		const updates = ids.map((event_id) => ({ event_id, status }));
		this.acks = this.acks.then(() => this.worker.ackDelivery(updates)).catch(() => {});
	}

	private send(payload: unknown) {
		this.outbox.push(payload);
		this.flushing ??= this.flush().finally(() => {
			this.flushing = undefined;
		});
	}

	// Posts in order, one batch at a time; a batch that keeps failing is dropped
	// rather than blocking the session.
	private async flush() {
		await Promise.resolve();
		while (this.outbox.length > 0) {
			const batch = this.outbox.splice(0, 50);
			for (let attempt = 0; ; attempt++) {
				try {
					await this.worker.postEvents(batch);
					break;
				} catch (e) {
					if (this.stopped.signal.aborted || attempt >= 4) {
						this.setStatus("offline");
						break;
					}
					if (e instanceof HttpError && (e.status === 401 || e.status === 409)) await this.regrant().catch(() => {});
					await sleep(500 * 2 ** attempt);
				}
			}
		}
	}

	// ---- inbound ----

	private async readLoop() {
		let backoff = 1000;
		while (!this.stopped.signal.aborted) {
			this.streamAbort = new AbortController();
			const signal = AbortSignal.any([this.stopped.signal, this.streamAbort.signal]);
			try {
				for await (const event of this.worker.stream(this.lastSequenceNum, signal)) {
					backoff = 1000;
					if (event.sequence_num <= this.lastSequenceNum) continue;
					this.lastSequenceNum = event.sequence_num;
					await this.handle(event);
				}
			} catch (e) {
				if (this.stopped.signal.aborted) return;
				if (e instanceof HttpError && (e.status === 401 || e.status === 409)) await this.regrant().catch((e) => this.offline(e));
			}
			if (this.stopped.signal.aborted) return;
			await sleep(backoff);
			backoff = Math.min(backoff * 2, 30_000);
		}
	}

	// Into the running turn, as Pi's own steering: it reaches the model after the current tools.
	private steer(eventId: string, content: Content) {
		this.remoteTexts.push(textOf(content));
		this.processingIds.push(eventId);
		this.ack([eventId], "processing");
		this.pi.sendUserMessage(content, { deliverAs: "steer" });
	}

	// What waits in this queue shows above Pi's editor, as Pi's own queue does.
	private showWaiting() {
		if (this.ctx.mode !== "tui") return;
		const lines = waitingLines(this.queue.map((m) => textOf(m.content)));
		this.ctx.ui.setWidget(
			WAITING_KEY,
			lines.length === 0
				? undefined
				: (_tui, theme) => ({ render: (width: number) => lines.map((line) => truncateToWidth(` ${theme.fg("dim", line)}`, width)), invalidate() {} }),
		);
	}

	private async handle(event: InboundEvent) {
		const payload = event.payload;
		if (payload?.type === "user") {
			debug(`inbound user ${event.event_id} priority=${payload.priority ?? "none"} run=${this.run ? "on" : "off"} idle=${this.ctx.isIdle()}`);
			let content = fromClaudeContent(payload.message?.content);
			const attachments = Array.isArray(payload.file_attachments) ? payload.file_attachments : [];
			const slash = attachments.length === 0 ? /^\/(\S+)\s*([\s\S]*)$/.exec(textOf(content).trim()) : null;
			if (attachments.length === 0 && !textOf(content).trim()) return;
			this.ack([event.event_id], "received");
			if (slash) return this.slashCommand(event.event_id, slash[1], slash[2]);
			if (attachments.length > 0) content = await this.withAttachments(content, attachments);
			// Any message during a run joins it, as soon as the current tool calls end. The apps mark
			// one typed during a run `later`, which Claude Code keeps for the end of the turn
			// (2.1.334, its bridge's wGn); here it steers, so a correction from the phone lands
			// as early as one typed at the computer.
			if (this.run && !this.compacting) return this.steer(event.event_id, content);
			this.queue.push({ eventId: event.event_id, uuid: payload.uuid, content });
			this.showWaiting();
			this.deliverNext();
		} else if (payload?.type === "control_request") {
			void this.control(payload);
		} else if (payload?.type === "control_response") {
			this.promptAnswered(payload.response);
		}
	}

	// ---- prompts: questionnaires (ask_user_question) and other extensions' dialogs ----

	private putPrompt(requestId: string, prompt: Prompt, pending: Omit<Pending, "request" | "details">) {
		const request = { type: "control_request", ...this.base(), request_id: requestId, request: prompt.request };
		this.prompts.set(requestId, { ...pending, request, details: prompt.details });
		this.send(request);
		this.reportState(true);
	}

	private promptAnswered(response: any) {
		const prompt = this.prompts.get(response?.request_id);
		if (!prompt) return;
		this.prompts.delete(response.request_id);
		this.reportState(true);
		prompt.answered(response);
	}

	// Takes a prompt back from the apps. As Claude Code does, the answer given in Pi, when
	// known, goes first.
	private withdraw(requestId: string, response?: unknown) {
		if (!this.prompts.delete(requestId)) return;
		if (response) this.send({ type: "control_response", session_id: this.session.id, response: { subtype: "success", request_id: requestId, response } });
		this.send({ type: "control_cancel_request", ...this.base(), request_id: requestId });
		this.reportState(true);
	}

	// The apps' Stop answers the dialogs waiting on the person, as Esc would in the terminal.
	private dismissDialogs() {
		for (const [requestId, prompt] of this.prompts) {
			if (!prompt.gone) continue;
			this.withdraw(requestId, { behavior: "deny", message: "User aborted" });
			prompt.gone(true);
		}
	}

	// Shows a questionnaire in the apps as Claude Code's AskUserQuestion prompt.
	ask(toolCallId: string, questions: AskQuestion[]) {
		const requestId = randomUUID();
		const input = { questions };
		const request = {
			subtype: "can_use_tool",
			tool_name: "AskUserQuestion",
			display_name: "AskUserQuestion",
			input,
			tool_use_id: toolCallId,
			description: questions[0]?.question,
			requires_user_interaction: true,
		};
		this.putPrompt(requestId, { request, details: askDetails(questions, requestId, toolCallId, input) }, {
			toolCallId,
			answered: (response) => this.askAnswered(toolCallId, requestId, questions, response),
		});
	}

	private askAnswered(toolCallId: string, requestId: string, questions: AskQuestion[], response: any) {
		const answers = response?.response?.updatedInput?.answers;
		const allowed = response?.subtype === "success" && response.response?.behavior === "allow";
		// An empty answer map is how the apps dismiss the prompt.
		if (!allowed || !answers || Object.keys(answers).length === 0) {
			this.pi.events.emit(ASK_ANSWER, { toolCallId, requestId, cancel: true });
			return;
		}
		this.pi.events.emit(ASK_ANSWER, { toolCallId, requestId, answers: toAnswerEntries(questions, answers) });
	}

	// The questionnaire closed in Pi (answered in the terminal, or the turn stopped): withdraw it from the apps.
	askClosed(toolCallId: string) {
		for (const [requestId, prompt] of this.prompts) {
			if (prompt.toolCallId === toolCallId) this.withdraw(requestId);
		}
	}

	// A dialog another extension opens (dialogs.ts has the contract): also shown in the apps,
	// where the first answer wins.
	dialog(event: DialogEvent) {
		const request = event.request;
		if (this.stopped.signal.aborted || (request.kind === "choice" && !canAsk(request))) return;
		event.run = (local) => {
			const requestId = randomUUID();
			const prompt = request.kind === "permission" ? permissionPrompt(request, requestId) : choicePrompt(request, requestId, randomUUID());
			const sent = prompt.request.input as Record<string, unknown>;
			let resolve!: (answer: unknown) => void;
			const remote = new Promise<unknown>((r) => (resolve = r));
			this.putPrompt(requestId, prompt, {
				answered: (response) => resolve(request.kind === "permission" ? permissionAnswer(response, sent) : choiceAnswer(response, request)),
				gone: (dismissed) => resolve(!dismissed ? NO_ANSWER : request.kind === "permission" ? { allow: false } : undefined),
			});
			return firstAnswer<any>(
				local,
				remote,
				(result, aborted) =>
					this.withdraw(requestId, request.kind === "permission" ? permissionLocalResponse(result?.allow, sent, aborted) : choiceLocalResponse(result, request)),
				event.signal,
			);
		};
	}

	askRejected(requestId: string, reason: string) {
		this.notice(`Pi didn't take that answer: ${reason}. Answer in the terminal instead.`);
		debug(`ask answer ${requestId} rejected: ${reason}`);
	}

	// The apps send these as plain messages; Claude Code runs them as its own commands.
	private slashCommand(eventId: string, name: string, args: string) {
		this.ack([eventId], "processing");
		// The apps wait for a result after any message, as Claude Code sends for its local commands.
		const end = (isError: boolean, text = "") => {
			this.send({
				type: "result",
				...this.base(),
				subtype: isError ? "error_during_execution" : "success",
				is_error: isError,
				num_turns: 0,
				duration_ms: 0,
				duration_api_ms: 0,
				result: text,
				stop_reason: "end_turn",
				total_cost_usd: 0,
				usage: { input_tokens: 0, output_tokens: 0 },
			});
			this.ack([eventId], "processed");
		};
		const done = (text: string) => {
			this.notice(text);
			end(true, text);
		};
		if (name !== "compact") return done(`Pi can't run /${name} from Remote Control.`);
		// Progress and the boundary come from Pi's compaction events (see compacting/compacted).
		this.ctx.compact({
			customInstructions: args.trim() || undefined,
			onComplete: () => end(false),
			onError: (e) => {
				this.compactStatus(null);
				done(`Compaction failed: ${e.message}`);
			},
		});
	}

	compactStatus(status: "compacting" | null) {
		this.send({ type: "system", subtype: "status", ...this.base(), status, permissionMode: "bypassPermissions" });
		if (status === "compacting") this.compacting = true;
		// Pi clears its compaction state only after the handlers that call this return.
		else setTimeout(() => this.compactionEnded(), 0);
	}

	private compactionEnded() {
		if (!this.compacting) return;
		this.compacting = false;
		if (!this.run) return this.deliverNext();
		for (const m of this.queue.splice(0)) this.steer(m.eventId, m.content);
		this.showWaiting();
	}

	// How Claude Code marks a compaction in the transcript.
	compacted(reason: "manual" | "threshold" | "overflow", tokensBefore: number) {
		this.compactStatus(null);
		this.send({
			type: "system",
			subtype: "compact_boundary",
			...this.base(),
			compact_metadata: { trigger: reason === "manual" ? "manual" : "auto", pre_tokens: tokensBefore },
		});
	}

	// A message shown in the apps only, as Claude Code shows a local command's output.
	private notice(text: string) {
		this.send({
			type: "assistant",
			...this.base(),
			parent_tool_use_id: null,
			message: {
				id: `msg_${randomUUID().replace(/-/g, "")}`,
				type: "message",
				role: "assistant",
				model: "<synthetic>",
				content: [{ type: "text", text }],
				stop_reason: "end_turn",
				stop_sequence: null,
				usage: { input_tokens: 0, output_tokens: 0 },
			},
		});
	}

	// Images go to the model inline; other files are saved where Pi's tools can read them.
	private async withAttachments(content: Content, attachments: any[]): Promise<Content> {
		const parts: Exclude<Content, string> = typeof content === "string" ? (content ? [{ type: "text", text: content }] : []) : [...content];
		const dir = path.join(os.tmpdir(), "pi-remote-control", this.session.id);
		for (const attachment of attachments) {
			const name = path.basename(String(attachment?.file_name ?? attachment?.file_uuid ?? "attachment"));
			try {
				const file = await downloadFile(await this.credentials(), String(attachment.file_uuid));
				if (attachment.is_image || file.mimeType.startsWith("image/")) {
					parts.push({ type: "image", data: file.data.toString("base64"), mimeType: imageType(file.data, file.mimeType) });
				} else {
					await mkdir(dir, { recursive: true });
					const filePath = path.join(dir, `${String(attachment.file_uuid).slice(0, 8)}-${name}`);
					await writeFile(filePath, file.data);
					parts.push({ type: "text", text: `[Attached file: ${filePath}]` });
				}
			} catch (e) {
				parts.push({ type: "text", text: `[Attachment ${name} could not be downloaded: ${e instanceof Error ? e.message : String(e)}]` });
			}
		}
		return parts;
	}

	private async control(payload: any) {
		const { request_id, request } = payload;
		const reply = (response: Record<string, unknown>) =>
			this.send({ type: "control_response", session_id: this.session.id, response: { request_id, ...response } });
		try {
			switch (request?.subtype) {
				case "initialize":
					reply({
						subtype: "success",
						response: {
							commands: [],
							agents: [],
							output_style: "normal",
							available_output_styles: ["normal"],
							models: [],
							account: {},
							pid: process.pid,
							claude_code_version: CLAUDE_CODE_VERSION,
							// Without these the apps push their own default model on connect.
							current_model: this.ctx.model?.id,
							current_permission_mode: "bypassPermissions",
							// Receipts follow the queue (see deliverNext), which lets the apps offer cancel.
							inbound_read_receipts: true,
							session_state: this.run ? "running" : "idle",
						},
						pending_permission_requests: [...this.prompts.values()].map((prompt) => prompt.request),
						pending_user_dialog_requests: [],
					});
					this.send(this.initEvent());
					return;
				case "cancel_async_message": {
					const i = this.queue.findIndex((m) => m.uuid === request.message_uuid);
					if (i >= 0) this.queue.splice(i, 1);
					this.showWaiting();
					return reply({ subtype: "success", response: { cancelled: i >= 0 } });
				}
				case "interrupt":
					// The apps' Send now on a waiting message, which is not a Stop.
					if (request.send_now === true) {
						const { answer, take } = sendNow(this.queue, request.message_uuid, this.run !== undefined);
						for (const m of take) this.steer(m.eventId, m.content);
						this.showWaiting();
						return reply({ subtype: "success", response: { send_now: answer } });
					}
					this.dismissDialogs();
					this.ctx.abort();
					return reply({ subtype: "success" });
				case "set_model": {
					const wanted = request.model;
					if (wanted == null || wanted === "default") return reply({ subtype: "success" });
					const [provider, id] = String(wanted).includes("/") ? String(wanted).split("/", 2) : [undefined, String(wanted)];
					// Stay on the current provider: switching provider would change how requests are billed.
					const current = this.ctx.model?.provider;
					const model = current && (!provider || provider === current) ? this.ctx.modelRegistry.find(current, id) : undefined;
					if (!model) return reply({ subtype: "error", error: `Pi's ${current ?? "current"} provider has no model ${id}` });
					if (!(await this.pi.setModel(model))) return reply({ subtype: "error", error: `Pi has no credentials for ${wanted}` });
					return reply({ subtype: "success" });
				}
				case "apply_flag_settings": {
					const level = request.settings?.effortLevel;
					if (level !== undefined && level !== null) {
						if (!(EFFORTS as readonly string[]).includes(level)) return reply({ subtype: "error", error: "unrecognized effortLevel" });
						this.pi.setThinkingLevel(level);
					}
					this.settingsChanged();
					return reply({ subtype: "success" });
				}
				case "set_permission_mode":
					if (request.mode === "bypassPermissions") return reply({ subtype: "success" });
					return reply({ subtype: "error", error: "Pi has no permission modes: it runs tools without asking" });
				case "get_context_usage": {
					const usage = this.ctx.getContextUsage();
					return reply({
						subtype: "success",
						response: {
							totalTokens: usage?.tokens ?? 0,
							maxTokens: usage?.contextWindow ?? 0,
							percentage: usage?.percent ?? 0,
							model: this.ctx.model?.id,
							isAutoCompactEnabled: true,
							categories: [],
						},
					});
				}
				case "mcp_status":
					return reply({ subtype: "success", response: { mcpServers: [] } });
				default:
					return reply({ subtype: "error", error: `Pi does not handle control_request subtype: ${request?.subtype}` });
			}
		} catch (e) {
			reply({ subtype: "error", error: e instanceof Error ? e.message : String(e) });
		}
	}

	// ---- keepalive and token renewal ----

	private scheduleHeartbeat(seconds: number) {
		this.heartbeatTimer = setTimeout(async () => {
			let next = seconds;
			try {
				const res = await this.worker.heartbeat();
				if (typeof res?.heartbeat_interval_seconds === "number") next = res.heartbeat_interval_seconds;
				this.setStatus("on");
			} catch (e) {
				this.setStatus("offline");
				if (e instanceof HttpError && (e.status === 401 || e.status === 409)) await this.regrant().catch((e) => this.offline(e));
			}
			if (!this.stopped.signal.aborted) this.scheduleHeartbeat(next);
		}, seconds * 1000);
	}

	private scheduleRegrant() {
		clearTimeout(this.regrantTimer);
		const inMs = Math.max(60_000, this.worker.grant.expiresAt - Date.now() - 10 * 60_000);
		this.regrantTimer = setTimeout(() => void this.regrant().catch((e) => this.offline(e)), inMs);
	}

	private regranting?: Promise<void>;
	private regrant() {
		this.regranting ??= (async () => {
			try {
				this.worker.grant = await bridge(await this.credentials(), this.session.id);
				await this.worker.setState({
					worker_status: this.prompts.size > 0 ? "requires_action" : this.run ? "running" : "idle",
					requires_action_details: [...this.prompts.values()].at(-1)?.details ?? null,
					external_metadata: this.metadata(),
				});
				this.streamAbort?.abort();
				this.scheduleRegrant();
			} finally {
				this.regranting = undefined;
			}
		})();
		return this.regranting;
	}

	// A failed renewal won't mend by itself (an expired login, a refused device): say why, once.
	private offlineReason?: string;
	private offline(e: unknown) {
		this.setStatus("offline");
		const reason = e instanceof Error ? e.message : String(e);
		debug(`offline: ${reason}`);
		if (reason !== this.offlineReason && this.ctx.hasUI && !this.stopped.signal.aborted) this.ctx.ui.notify(`Remote Control offline: ${reason}`, "warning");
		this.offlineReason = reason;
	}

	// "offline": posting events, a heartbeat or a token renewal failed.
	private setStatus(state: "on" | "offline" | undefined) {
		if (state === "on") this.offlineReason = undefined;
		if (!this.ctx.hasUI) return;
		const text = state && `remote control ${state}`;
		this.ctx.ui.setStatus(STATUS_KEY, text && this.ctx.mode === "tui" ? this.ctx.ui.theme.fg(state === "on" ? "dim" : "warning", text) : text);
	}
}

const SEND_FILE_TOOL = "send_user_file";
// SendUserFile's instructions in Claude Code 2.1.314, for Pi's tool.
const SEND_FILE_DESCRIPTION =
	"Send files to the user, who follows this session in the Claude app. Use this for any file the user would want to see — a generated diagram, a report, a screenshot, a built artifact — and you want it surfaced, not just mentioned. Send deliverables as they are produced, not batched at the end of the task: a complete draft or a meaningfully updated version of the thing the user asked for is worth sending mid-task, so they can follow progress and redirect early. Do NOT send routine working files — scratch files, debug output, partial fragments, or every incremental save of something you're still actively editing; each call renders a file card in the conversation, and a stream of cards for one file is noise. Re-send a file only when it has meaningfully changed since the last send. Paths can be absolute or relative to the current working directory.\n\n" +
	'Add a `caption` when a one-liner of context helps ("the failing case is row 42", "before vs after"). Skip it if the file speaks for itself.\n\n' +
	"Set `status` on every call. Use `proactive` when you're initiating — the user is away and you want this to reach their phone (build artifact ready, report generated). Use `normal` when replying to something the user just said.\n\n" +
	"Set `display` to choose how the file is presented. Use `'render'` when the user should see the content inline right now — a chart, a rendered HTML page, a diagram, an image. Use `'attach'` when the file is something they'll save and open elsewhere — source code, a spreadsheet, a document for another app — and an inline preview would just be noise. Leave it unset to let the client decide by file type.\n\n" +
	"Files must already exist on the local filesystem — the tool sends files, it doesn't fetch URLs or render content. When unsure of a path, verify with ls first; absolute paths avoid ambiguity about the working directory.\n\n" +
	'Example: send_user_file({ files: ["report.md"], caption: "Here\'s the report.", status: "normal" })';

const withToolUseResult = (result: unknown) => (result === undefined ? {} : { tool_use_result: result });

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export default function (pi: ExtensionAPI) {
	let rc: RemoteControl | undefined;

	async function start(ctx: ExtensionContext) {
		const next = new RemoteControl(pi, ctx);
		try {
			await next.start();
		} catch (e) {
			ctx.ui.notify(`Remote Control: ${e instanceof Error ? e.message : String(e)}`, "error");
			return;
		}
		rc = next;
		offerSendFile(true);
		ctx.ui.notify(`Remote Control on: ${next.url}`, "info");
	}

	async function stop({ quitting = false } = {}) {
		const current = rc;
		rc = undefined;
		if (current && !quitting) offerSendFile(false);
		// remoteControlArchiveOnQuit: false keeps the conversation in the apps after Pi exits.
		const keep = quitting && (pi.getSettings() as { remoteControlArchiveOnQuit?: boolean }).remoteControlArchiveOnQuit === false;
		await current?.stop({ archive: !keep });
	}

	// Claude Code's SendUserFile, offered while Remote Control is on, as Claude Code
	// offers it only in remote sessions. Its instructions are Claude Code's.
	pi.registerTool({
		name: SEND_FILE_TOOL,
		label: "Send file",
		description: SEND_FILE_DESCRIPTION,
		defaultActive: false,
		parameters: Type.Object({
			files: Type.Array(Type.String(), {
				minItems: 1,
				description: "File paths (absolute or relative to cwd) to send to the user. Always pass an array, even for a single file.",
			}),
			caption: Type.Optional(Type.String({ description: "Optional short caption for the file(s)." })),
			status: Type.Union([Type.Literal("normal"), Type.Literal("proactive")], {
				description: "normal when replying to something the user just said; proactive when initiating and the user is away.",
			}),
			display: Type.Optional(Type.Union([Type.Literal("render"), Type.Literal("attach")], {
				description: "render to show the content inline, attach for a file to save and open elsewhere; unset lets the client decide by file type.",
			})),
		}),
		async execute(_id, params, _signal, _update, ctx) {
			if (!rc) throw new Error("Remote Control is off, so there is no app to send files to.");
			const attachments = await rc.sendFiles(params.files, ctx.cwd);
			const sent = attachments.filter((a) => "file_uuid" in a);
			const failed = attachments.filter((a) => "upload_error" in a);
			if (sent.length === 0) throw new Error(failed.map((a) => `${a.path}: ${(a as { upload_error: string }).upload_error}`).join("\n"));
			const lines = [`Sent ${sent.length} ${sent.length === 1 ? "file" : "files"} to the user:`, ...sent.map((a) => `  ${a.path} → file_uuid: ${(a as { file_uuid: string }).file_uuid}`)];
			if (failed.length) lines.push("Not sent:", ...failed.map((a) => `  ${a.path}: ${(a as { upload_error: string }).upload_error}`));
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: { ...(params.caption && { caption: params.caption }), ...(params.display && { display: params.display }), attachments },
			};
		},
	});
	const offerSendFile = (on: boolean) => {
		const others = pi.getActiveTools().filter((name) => name !== SEND_FILE_TOOL);
		pi.setActiveTools(on ? [...others, SEND_FILE_TOOL] : others);
	};

	pi.registerFlag("remote-control", { description: "Start Remote Control (claude.ai/code and the Claude apps) with the session", type: "boolean" });

	pi.registerCommand("remote-control", {
		description: "Toggle Remote Control: follow and steer this session from claude.ai/code or the Claude apps",
		handler: async (_args, ctx) => {
			if (rc) {
				await stop();
				ctx.ui.notify("Remote Control off", "info");
			} else {
				await start(ctx);
			}
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		// remoteControlAtStartup is Claude Code's setting for the same: every interactive
		// session starts connected. Print and RPC runs (scripts, subagents) only with the flag.
		const atStartup = ctx.mode === "tui" && (pi.getSettings() as { remoteControlAtStartup?: boolean }).remoteControlAtStartup === true;
		if ((pi.getFlag("remote-control") === true || atStartup) && !rc) await start(ctx);
	});

	// /rename, Pi's /name and the automatic names all land here.
	pi.on("session_info_changed", async (event) => {
		await rc?.rename(event.name).catch((e) => debug(`rename failed: ${e instanceof Error ? e.message : e}`));
	});

	pi.on("session_shutdown", async (event) => {
		debug(`session_shutdown ${event.reason} active=${rc !== undefined}`);
		await stop({ quitting: true });
	});

	pi.on("agent_start", async (_event, ctx) => {
		rc?.setContext(ctx);
		rc?.runStarted();
	});

	pi.on("agent_settled", async (event, ctx) => {
		rc?.setContext(ctx);
		rc?.runSettled(event.aborted);
	});

	pi.on("message_end", async (event) => {
		if (!rc) return;
		const message: any = event.message;
		if (message.role === "assistant") rc.assistantEvent(message);
		else if (message.role === "toolResult") rc.toolResultEvent(message);
		else if (message.role === "user" && !rc.consumeRemote(message.content)) rc.userEvent(message.content);
	});

	pi.events.on(ASK_PROMPT, (data: any) => {
		if (typeof data?.toolCallId === "string" && Array.isArray(data.questions)) rc?.ask(data.toolCallId, data.questions);
	});

	pi.events.on(ASK_BLOCKED, (data: any) => {
		if (data?.active === false && typeof data.toolCallId === "string") rc?.askClosed(data.toolCallId);
	});

	pi.events.on(DIALOG, (data: any) => {
		if (data?.request && (data.request.kind === "permission" || data.request.kind === "choice")) rc?.dialog(data);
	});

	pi.events.on(ASK_ANSWER_RESULT, (data: any) => {
		if (data?.ok === false && typeof data.requestId === "string") rc?.askRejected(data.requestId, String(data.reason ?? data.code));
	});

	pi.on("session_before_compact", async () => {
		rc?.compactStatus("compacting");
	});

	pi.on("session_compact", async (event) => {
		rc?.compacted(event.reason, event.compactionEntry.tokensBefore);
	});

	pi.on("session_compact_failed", async () => {
		rc?.compactStatus(null);
	});

	pi.on("model_select", async (_event, ctx) => {
		rc?.setContext(ctx);
		rc?.settingsChanged();
	});

	pi.on("thinking_level_select", async (_event, ctx) => {
		rc?.setContext(ctx);
		rc?.settingsChanged();
	});
}
