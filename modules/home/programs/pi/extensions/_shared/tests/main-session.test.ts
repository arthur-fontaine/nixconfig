import assert from "node:assert/strict";
import { test } from "node:test";
import { isSubagentSession, mainSessionOnly } from "../main-session.ts";

const ctx = (over: { hasUI?: boolean; parentSession?: string; file?: string }) =>
	({
		hasUI: over.hasUI ?? false,
		sessionManager: { getHeader: () => ({ parentSession: over.parentSession }), getSessionFile: () => over.file },
	}) as never;

test("a session with a UI is the main one; one without a UI is a subagent when it has a parent or no file", () => {
	assert.equal(isSubagentSession(ctx({ hasUI: true })), false);
	assert.equal(isSubagentSession(ctx({ parentSession: "p", file: "f" })), true);
	assert.equal(isSubagentSession(ctx({ file: undefined })), true);
	assert.equal(isSubagentSession(ctx({ file: "f" })), false);
});

test("mainSessionOnly skips the handlers for the whole of a subagent's session", () => {
	const handlers: Record<string, (e: unknown, c: never) => unknown> = {};
	const pi = { on: (event: string, h: (e: unknown, c: never) => unknown) => (handlers[event] = h) } as never;
	const seen: string[] = [];
	const wrapped = mainSessionOnly(pi) as unknown as { on(e: string, h: (e: unknown, c: never) => unknown): void };
	wrapped.on("session_start", () => seen.push("start"));
	wrapped.on("agent_end", () => seen.push("end"));
	handlers.session_start({}, ctx({ parentSession: "p" }));
	handlers.agent_end({}, ctx({ parentSession: "p" }));
	assert.deepEqual(seen, []);
	handlers.session_start({}, ctx({ hasUI: true }));
	handlers.agent_end({}, ctx({ hasUI: true }));
	assert.deepEqual(seen, ["start", "end"]);
});
