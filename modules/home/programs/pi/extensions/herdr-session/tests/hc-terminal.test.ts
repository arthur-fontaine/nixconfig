import assert from "node:assert/strict";
import test from "node:test";
import { noteParent } from "../hc-terminal.ts";

test("a worker notes its hc parent and the parent's session file", async () => {
	const terminals: Record<string, { parent?: string | null; labels?: Record<string, string> }> = {
		t2: { parent: "t1" },
		t1: { parent: null, labels: { "pi.session": "/s/thread.jsonl" } },
	};
	assert.deepEqual(await noteParent("t2", async (t) => terminals[t]), { terminal: "t2", parent: "t1", parentSession: "/s/thread.jsonl" });
	assert.deepEqual(await noteParent("t1", async (t) => terminals[t]), { terminal: "t1", parent: null, parentSession: null });
	assert.deepEqual(await noteParent("t9", async () => undefined), { terminal: "t9", parent: null, parentSession: null });
});
