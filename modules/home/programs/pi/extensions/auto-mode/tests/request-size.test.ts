// The classifier's request stays within its model's window on a session shaped like the
// kraaft orchestrator's (2026-12): four compactions, ~4000 entries, codemode scripts and hc
// worker reports making ~2M projected chars over the whole branch. There, every check failed
// with "prompt is too long: 1027604 tokens > 1000000 maximum".
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { wrap } from "../../full-history/index.ts";
import { buildSystemPrompt, loadTemplates, userIdentity } from "../prompt.ts";
import { type Budget, callLine, contextWindow, type Entry, requestHistory, SUMMARY_PREFIX, transcriptBudget } from "../transcript.ts";

loadTemplates(path.join(path.dirname(process.argv[1]!), ".."));
const SYSTEM = buildSystemPrompt({ rules: {}, identity: userIdentity({}), severity: true });
const LEADING = "x".repeat(11_670);
// The API's count for that request was 1 token per 2.11 chars (2,170,561 chars, 1,027,604
// tokens); the transcript alone, codemode scripts and JSON escapes, about 2.05.
const CHARS_PER_TOKEN = 2.05;
const WINDOW = 1_000_000;

type E = Entry & { id: string; parentId: string | null; firstKeptEntryId?: string };

// Pi 1.7.0's SessionManager.buildContextEntries (dist/core/session-manager.js) on a linear
// branch: the latest compaction, the entries it kept, then those after it.
class Manager {
	entries: E[];
	constructor(entries: E[]) {
		this.entries = entries;
	}
	getBranch(): E[] {
		return this.entries;
	}
	buildContextEntries(): E[] {
		const path = this.entries;
		const at = path.findLastIndex((e) => e.type === "compaction");
		if (at < 0) return path;
		const compaction = path[at]!;
		const out = [compaction];
		let kept = false;
		for (let i = 0; i < at; i++) {
			if (path[i]!.id === compaction.firstKeptEntryId) kept = true;
			if (kept) out.push(path[i]!);
		}
		return [...out, ...path.slice(at + 1)];
	}
}
// full-history's wrap, as it is in Arthur's Pi: it replaces the method on the class.
wrap(Manager.prototype as never);

const script = (n: number) => `// turn ${n}\nconst r = await tools.bash({ command: "git -C ../repo log --oneline -5 && pnpm -s run typecheck" });\n${"const line = r.output.split('\\n').filter((l) => l.includes(\"error\"));\n".repeat(11)}return r.output;`;

// `turns` assistant calls, each with its result; a person's message every 5th, and every 3rd
// of those a worker's hc report; a compaction after each of `compactAt`, keeping the last 40.
function orchestrator(turns: number, compactAt: number[]): { entries: E[]; lastCall: string } {
	const entries: E[] = [];
	let last: string | null = null;
	let lastCall = "";
	const push = (e: Omit<E, "id" | "parentId">) => {
		const id = `e${entries.length}`;
		entries.push({ ...e, id, parentId: last } as E);
		last = id;
		return id;
	};
	for (let n = 0; n < turns; n++) {
		if (n % 5 === 0) {
			const text = n % 15 === 0 ? `<hc from="t1ff w${n}">w${n} DONE. ${"report line. ".repeat(125)}</hc>` : `turn ${n}: ${"on continue ? ".repeat(20)}`;
			push({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
		}
		lastCall = `call${n}`;
		push({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: lastCall, name: "codemode", arguments: { code: script(n) } }] } });
		push({ type: "message", message: { role: "toolResult", toolCallId: lastCall, toolName: "codemode", content: [{ type: "text", text: "ok" }] } });
		if (compactAt.includes(n)) {
			push({ type: "compaction", summary: `summary at ${n}: ${"done; ".repeat(1500)}`, firstKeptEntryId: entries[Math.max(0, entries.length - 40)]!.id } as never);
		}
	}
	return { entries, lastCall };
}

function request(history: string[], action: string): { chars: number; tokens: number } {
	const chars = SYSTEM.length + LEADING.length + "<transcript>\n</transcript>\n".length + history.join("").length + action.length;
	return { chars, tokens: Math.round(chars / CHARS_PER_TOKEN) };
}

test("a nested call in a long session with compactions stays under the classifier's window", () => {
	const { entries, lastCall } = orchestrator(1800, [100, 700, 1000, 1600]);
	const pending = { toolCallId: `${lastCall}/1`, parentToolCallId: lastCall, toolName: "bash", input: { command: "git status" } };
	const history = requestHistory(new Manager(entries), pending, new Set());
	const { chars, tokens } = request(history, callLine("bash", pending.input));
	console.log(`branch ${entries.length} entries; request ${chars} chars ≈ ${tokens} tokens`);
	assert.ok(tokens < WINDOW, `${tokens} tokens > ${WINDOW}`);
	const text = history.join("");
	assert.ok(!text.includes("// turn 1500\\n"), "a call from before the latest compaction's kept range is in the transcript");
	assert.ok(text.includes("// turn 1599\\n") && text.includes(`// turn ${1799}\\n`), "the kept range and what follows are in it");
	assert.equal(text.split(SUMMARY_PREFIX).length - 1, 1, "only the latest compaction's summary");
});

test("a post-compaction history over the budget keeps the summary and the newest lines", () => {
	const { entries, lastCall } = orchestrator(1800, [5]);
	const pending = { toolCallId: "next", toolName: "bash", input: { command: "rm -rf build" } };
	const budget = { chars: 300_000, step: 75_000 };
	const history = requestHistory(new Manager(entries), pending, new Set(), budget);
	const text = history.join("");
	console.log(`history ${text.length} chars for a budget of ${budget.chars}`);
	assert.ok(text.length <= budget.chars, `${text.length} > ${budget.chars}`);
	assert.ok(text.startsWith(`{"user":"${SUMMARY_PREFIX}`), "the summary comes first");
	assert.ok(text.includes(`{"omitted":`), "the cut is marked");
	assert.ok(text.includes(JSON.stringify(`// turn ${1799}\n`).slice(1, -1)), "the newest call is kept");
	assert.ok(!text.includes("// turn 10\\n"), "the oldest calls are dropped");
	assert.ok(lastCall);
});

test("the cut moves in steps, so the next check reads the same prefix from the cache", () => {
	const budget = { chars: 300_000, step: 75_000 };
	const pending = { toolCallId: "next", toolName: "bash", input: { command: "rm -rf build" } };
	const firstKept = (turns: number) => {
		const lines = requestHistory(new Manager(orchestrator(turns, [5]).entries), pending, new Set(), budget).join("").split("\n");
		return lines.find((l) => l.includes("// turn"))!.match(/turn (\d+)/)![1];
	};
	assert.equal(firstKept(1800), firstKept(1801));
	assert.equal(firstKept(1800), firstKept(1810));
});

test("a history that alone outgrows the window is cut to the model's budget", () => {
	// One early compaction, then ~2M chars of calls: what the model reads is itself too long.
	const { entries } = orchestrator(1800, [5]);
	const pending = { toolCallId: "next", toolName: "bash", input: { command: "rm -rf build" } };
	const action = callLine("bash", pending.input);
	for (const model of ["claude-sonnet-5[1m]", "claude-sonnet-5"]) {
		const fixed = SYSTEM.length + LEADING.length + action.length + 600;
		const history = requestHistory(new Manager(entries), pending, new Set(), transcriptBudget(model, fixed));
		const { chars, tokens } = request(history, action);
		console.log(`${model}: request ${chars} chars ≈ ${tokens} tokens`);
		assert.ok(tokens + 8192 + 2048 < contextWindow(model), `${model}: ${tokens} tokens`);
	}
});

test("the cut stays put when the action under review changes the budget a little", () => {
	const { entries } = orchestrator(1800, [5]);
	const pending = { toolCallId: "next", toolName: "bash", input: { command: "rm -rf build" } };
	const firstKept = (budget: Budget) =>
		requestHistory(new Manager(entries), pending, new Set(), budget)
			.join("")
			.split("\n")
			.find((l) => l.includes("// turn"))!
			.match(/turn (\d+)/)![1];
	const model = "claude-sonnet-5";
	assert.equal(firstKept(transcriptBudget(model, 150_000)), firstKept(transcriptBudget(model, 154_000)));
});
