import assert from "node:assert/strict";
import test from "node:test";
import extension from "../index.ts";
import { NOT_RUN } from "../watch.ts";

// Pi as the extension sees it: its handlers by event, and the session's queue.
function host() {
	const handlers = new Map<string, (event: any, ctx: any) => any>();
	const queue = { pending: 0 };
	extension({ on: (name: string, handler: any) => handlers.set(name, handler) } as any);
	const ctx = { hasPendingMessages: () => queue.pending > 0 };
	const emit = (name: string, event: any) => handlers.get(name)?.({ type: name, ...event }, ctx);
	return {
		queue,
		steer() {
			emit("input", { text: "stop", source: "interactive", streamingBehavior: "steer" });
			queue.pending++;
		},
		followUp() {
			emit("input", { text: "later", source: "interactive", streamingBehavior: "followUp" });
			queue.pending++;
		},
		deliver() {
			queue.pending--;
			emit("message_start", { message: { role: "user", content: [{ type: "text", text: "stop" }] } });
		},
		nested: (id: string, parent: string) =>
			emit("tool_call", { toolCallId: id, parentToolCallId: parent, toolName: "bash", input: { command: `kill ${id.split("/").at(-1)}` } }),
		topLevel: (id: string) => emit("tool_call", { toolCallId: id, toolName: "codemode", input: {} }),
		result: (id: string, parent?: string) =>
			emit("tool_result", { toolCallId: id, ...(parent && { parentToolCallId: parent }), toolName: "codemode", input: {}, content: [{ type: "text", text: "Script failed" }], isError: true }),
		settle: () => emit("agent_settled", {}),
		turn: () => emit("turn_start", { turnIndex: 1, timestamp: Date.now() }),
	};
}

test("a script's nested calls run while no steer waits", () => {
	const pi = host();
	assert.equal(pi.nested("c/1", "c"), undefined);
	assert.equal(pi.result("c"), undefined);
});

test("once a steer waits, the script's next nested call is not run, and its result says so", () => {
	const pi = host();
	assert.equal(pi.nested("c/1", "c"), undefined);
	pi.steer();
	assert.deepEqual(pi.nested("c/2", "c"), { block: true, reason: NOT_RUN });
	assert.deepEqual(pi.nested("c/3", "c"), { block: true, reason: NOT_RUN });
	const content = pi.result("c").content;
	assert.equal(content[0].text, "Script failed");
	assert.match(content[1].text, /^\[2 nested calls were not run: a message from the user arrived/);
	assert.match(content[1].text, /no effects: bash \{"command":"kill 2"\}; bash \{"command":"kill 3"\}\. The message follows\.\]$/);
	// Counted once.
	assert.equal(pi.result("c"), undefined);
});

test("calls of a nested tool are cut for the script that started them", () => {
	const pi = host();
	pi.steer();
	assert.ok(pi.nested("c/1/1", "c/1")?.block);
	assert.match(pi.result("c").content[1].text, /^\[1 nested call was not run/);
});

test("top-level calls are left alone: Pi hands the steer over after them, as Claude Code does", () => {
	const pi = host();
	pi.steer();
	assert.equal(pi.topLevel("t1"), undefined);
});

test("a follow-up never cuts a script", () => {
	const pi = host();
	pi.followUp();
	assert.equal(pi.nested("c/1", "c"), undefined);
});

test("once the steer reached the model, the next script runs whole", () => {
	const pi = host();
	pi.steer();
	assert.ok(pi.nested("c/1", "c")?.block);
	pi.result("c");
	pi.deliver();
	assert.equal(pi.nested("d/1", "d"), undefined);
});

test("a steer an input handler took (never queued) cuts nothing", () => {
	const pi = host();
	pi.steer();
	pi.queue.pending = 0;
	assert.equal(pi.nested("c/1", "c"), undefined);
});

test("a steer that never queued stops counting at the next turn, even beside a follow-up", () => {
	const pi = host();
	pi.steer();
	pi.queue.pending = 0; // intercom took it
	pi.followUp();
	pi.turn();
	assert.equal(pi.nested("c/1", "c"), undefined);
});

test("a steer sent once the turn started cuts the script the model then starts", () => {
	const pi = host();
	pi.turn();
	pi.steer();
	assert.ok(pi.nested("c/1", "c")?.block);
});

test("the end of a run forgets what was left", () => {
	const pi = host();
	pi.steer();
	pi.settle();
	pi.queue.pending = 0;
	pi.followUp();
	assert.equal(pi.nested("c/1", "c"), undefined);
});
