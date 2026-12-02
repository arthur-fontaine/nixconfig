import assert from "node:assert/strict";
import { test } from "node:test";
import { type BrowserTransport } from "../bridge.ts";
import { callBrowserTool, ToolError } from "../calls.ts";
import { asToolError } from "../errors.ts";

// The extension's text when its check of the page's address with Anthropic's service
// fails (1.0.109's url_hash_check, which fails closed).
const GENERIC = "Could not verify this site's safety category. Blocking as a precaution — try again in a moment.";

/** The extension refusing every call, as it does while the session's tab is on a too-long address. */
const refusing: BrowserTransport = {
	async callTool() {
		return { tool_use_id: "x", result: { content: [{ type: "text", text: GENERIC }], is_error: true } };
	},
	close() {},
};

async function failure(tool: string, args: Record<string, unknown>, where?: { tabId?: number; host?: string }) {
	try {
		await callBrowserTool(tool, args, { client: refusing, options: () => ({}) });
	} catch (error) {
		return asToolError(error, where).message;
	}
	assert.fail("the call should have failed");
}

test("the safety-category block says why, that retrying won't help, and what to do", async () => {
	const message = await failure("browser_batch", { actions: [{ name: "computer", input: { action: "wait", duration: 1, tabId: 7 } }] }, { tabId: 7, host: "console.cloud.google.com" });
	assert.ok(message.startsWith(GENERIC), "the extension's own text comes first");
	assert.match(message, /8,192 characters/);
	assert.match(message, /tab 7 \(console\.cloud\.google\.com\)/);
	assert.match(message, /retry/i);
	assert.match(message, /navigate included/);
	assert.match(message, /another tab of this session still works/);
	assert.match(message, /calls on every tab fail/);
	assert.match(message, /ask the person/i);
	assert.match(message, /signed in/);
});

test("a call that names no tab still gets the explanation", async () => {
	const message = await failure("tabs_context_mcp", {});
	assert.match(message, /8,192 characters/);
	assert.match(message, /the session's tab/);
});

test("a batch's step refused the same way is explained too", () => {
	const message = asToolError(new ToolError(`actions[0] (computer:wait) failed: ${GENERIC} (1 prior result discarded; 2 not run)`)).message;
	assert.ok(message.startsWith("actions[0] (computer:wait) failed: "), "the extension's text comes first");
	assert.match(message, /8,192 characters/);
});

test("other errors are left as they are", () => {
	const other = new ToolError("Tab 3 is not in Claude's tab group for this session.");
	assert.equal(asToolError(other), other);
	assert.equal(asToolError(new ToolError("This site is blocked.")).message, "This site is blocked.");
});
