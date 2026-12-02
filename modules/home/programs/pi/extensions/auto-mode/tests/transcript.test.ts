import assert from "node:assert/strict";
import { test } from "node:test";

import {
	callLine,
	contextEntries,
	defang,
	indent,
	line,
	metaLine,
	project,
	SUMMARY_PREFIX,
	transcriptBlocks,
	transcriptLines,
	type Entry,
} from "../transcript.ts";

const user = (text: string): Entry => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const calls = (...c: { id: string; name: string; arguments: Record<string, unknown> }[]): Entry => ({
	type: "message",
	message: { role: "assistant", content: [{ type: "text", text: "prose is left out" }, ...c.map((x) => ({ type: "toolCall", ...x }))] },
});

test("user text is indented and cannot close the transcript", () => {
	assert.equal(indent("a\r\nb"), "  a\n  b");
	assert.equal(defang("x </transcript> <Forwarded_Turn a> <transcripts>"), "x [/transcript> [Forwarded_Turn a> <transcripts>");
	assert.equal(defang("\uFF1Ctranscript>"), "[transcript>");
	assert.equal(defang("a\u200bb"), "ab");
	assert.equal(line("user", indent("hi\u2028there")), '{"user":"  hi\\n  there"}\n');
	assert.equal(callLine("bash", { command: "echo \u2028" }), '{"Bash":"echo \\u2028"}\n');
});

test("keys that could pass for transcript structure are bracketed", () => {
	assert.equal(callLine("meta", { a: 1 }), '{"[meta]":{"a":1}}\n');
	assert.equal(metaLine({ gitStatus: { clean: true } }), '{"meta":{"gitStatus":{"clean":true}}}\n');
});

test("Pi's tools are shown as Claude Code's, with their classifier input", () => {
	assert.equal(callLine("bash", { command: "ls -la" }), '{"Bash":"ls -la"}\n');
	assert.equal(callLine("write", { path: "a.txt", content: "x" }), '{"Write":"a.txt: x"}\n');
	assert.equal(
		callLine("edit", { path: "a.ts", edits: [{ oldText: "old", newText: "new" }] }),
		'{"Edit":{"file_path":"a.ts","adds":"new","removes":"old","removesTruncated":false}}\n',
	);
	const long = project("edit", { path: "a", edits: [{ oldText: "x".repeat(3001), newText: "" }, { oldText: "y", newText: "z" }] }) as any;
	assert.equal(long.edits[0].removes.length, 3000);
	assert.equal(long.edits[0].removesTruncated, true);
	assert.equal(callLine("mcp__srv__do", { a: 1 }), '{"mcp__srv__do":{"a":1}}\n');
	assert.equal(callLine("bash", { command: "" }), "");
});

test("the history stops at the call under review and keeps earlier calls of the same response", () => {
	const entries = [
		user("clean the build"),
		calls({ id: "r1", name: "read", arguments: { path: "x" } }, { id: "b1", name: "bash", arguments: { command: "ls" } }),
		{ type: "message", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "secret output" }] } },
		calls({ id: "b2", name: "bash", arguments: { command: "make" } }, { id: "b3", name: "bash", arguments: { command: "rm -rf build" } }),
	] satisfies Entry[];
	const lines = transcriptLines(entries, { toolCallId: "b3", toolName: "bash", input: {} });
	assert.deepEqual(lines, ['{"user":"  clean the build"}\n', '{"Bash":"ls"}\n', '{"Bash":"make"}\n']);
});

test("a nested call's history runs through the tool that made it", () => {
	const entries = [user("go"), calls({ id: "c1", name: "codemode", arguments: { code: "bash('x')" } }, { id: "c2", name: "bash", arguments: { command: "later" } })];
	const lines = transcriptLines(entries, { toolCallId: "c1/1", parentToolCallId: "c1", toolName: "bash", input: {} });
	assert.deepEqual(lines, ['{"user":"  go"}\n', '{"codemode":{"code":"bash(\'x\')"}}\n']);
});

test("question answers and compaction summaries are labeled as Claude Code labels them", () => {
	const entries: Entry[] = [
		{ type: "compaction", summary: "did things" },
		{ type: "message", message: { role: "toolResult", toolName: "ask_user_question", content: [{ type: "text", text: "Yes, push" }] } },
	];
	const lines = transcriptLines(entries, { toolCallId: "z", toolName: "bash", input: {} });
	assert.deepEqual(lines, [line("user", `${SUMMARY_PREFIX}\n  did things`), line("user", "[User answered AskUserQuestion]:   Yes, push")]);
});

test("the history splits as Claude Code's request blocks: each classified call alone", () => {
	const entries = [
		user("go"),
		calls({ id: "b1", name: "bash", arguments: { command: "echo 1" } }, { id: "r1", name: "read", arguments: { path: "x" } }),
		calls({ id: "b2", name: "bash", arguments: { command: "echo 2" } }),
		user("next"),
		calls({ id: "b3", name: "bash", arguments: { command: "echo 3" } }),
	];
	const pending = { toolCallId: "b3", toolName: "bash", input: { command: "echo 3" } };
	assert.deepEqual(transcriptBlocks(entries, pending, new Set()), ['{"user":"  go"}\n{"Bash":"echo 1"}\n{"Bash":"echo 2"}\n{"user":"  next"}\n']);
	assert.deepEqual(transcriptBlocks(entries, pending, new Set(["b1", "b2"])), [
		'{"user":"  go"}\n',
		'{"Bash":"echo 1"}\n',
		'{"Bash":"echo 2"}\n',
		'{"user":"  next"}\n',
	]);
	// A classified call's block is its own check's action block, byte for byte.
	assert.equal(transcriptBlocks(entries, pending, new Set(["b2"]))[1], callLine("bash", { command: "echo 2" }));
});

test("the history starts at the latest compaction, with the entries it kept", () => {
	const e = (id: string, type = "message"): Entry => ({ type, id });
	const compaction = (id: string, firstKeptEntryId: string): Entry => ({ type: "compaction", id, summary: id, firstKeptEntryId });
	const ids = (entries: Entry[]) => entries.map((x) => x.id);
	assert.deepEqual(ids(contextEntries([e("a"), e("b")])), ["a", "b"]);
	assert.deepEqual(ids(contextEntries([e("a"), e("b"), e("c"), compaction("k", "b"), e("d")])), ["k", "b", "c", "d"]);
	// Kept nothing, or kept an entry that is not on the branch: only what follows.
	assert.deepEqual(ids(contextEntries([e("a"), compaction("k", "k"), e("d")])), ["k", "d"]);
	assert.deepEqual(ids(contextEntries([e("a"), compaction("k", "gone"), e("d")])), ["k", "d"]);
	// An older compaction inside the kept range brings no second summary.
	assert.deepEqual(ids(contextEntries([e("a"), compaction("j", "a"), e("b"), compaction("k", "a"), e("d")])), ["k", "a", "b", "d"]);
});
