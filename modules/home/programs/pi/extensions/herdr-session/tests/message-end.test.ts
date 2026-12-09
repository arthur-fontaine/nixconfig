import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { latestIn } from "../diagnostics.ts";

// index.ts imports Pi's package, which isn't installed here: only getAgentDir is used, so a stub stands in.
registerHooks({
	resolve(specifier, context, next) {
		if (specifier !== "@earendil-works/pi-coding-agent") return next(specifier, context);
		return { url: "pi-stub:agent", shortCircuit: true };
	},
	load(url, context, next) {
		if (url !== "pi-stub:agent") return next(url, context);
		return { format: "module", source: "export const getAgentDir = () => process.env.PI_CODING_AGENT_DIR;", shortCircuit: true };
	},
});
const { default: extension } = await import("../index.ts");

// One recorded rate-limit diagnostic, as Pi stores it in the assistant message.
const message = {
	role: "assistant",
	diagnostics: [
		{
			type: "claude-code.rate-limit",
			timestamp: 1_796_000_000_000,
			details: {
				unifiedWindows: { five_hour: { utilization: 0.31, resetsAt: 1796775000, status: "allowed" }, seven_day: { utilization: 0.62, resetsAt: 1797073200 } },
				overageStatus: "rejected",
				isUsingOverage: false,
			},
		},
	],
};

test("the message_end write and the session-file read give the same usage record", async () => {
	const dir = mkdtempSync(path.join(tmpdir(), "herdr-compare-"));
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		const handlers: Record<string, (event: unknown) => Promise<void>> = {};
		extension({ on: (name: string, fn: (event: unknown) => Promise<void>) => (handlers[name] = fn) } as never);
		const before = Date.now();
		await handlers.message_end({ message });
		const written = JSON.parse(readFileSync(path.join(dir, "claude-usage.json"), "utf8"));

		const line = JSON.stringify({ type: "message", message });
		const read = latestIn([line]);
		assert.ok(read);
		// The live write stamps when the response was handled; the file read, the diagnostic's own stamp.
		assert.ok(written.at >= before);
		assert.equal(read.at, 1_796_000_000_000);
		const { at: _a, ...w } = written;
		const { at: _b, ...r } = read;
		assert.deepEqual(r, w);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
