// The model behind survival.mjs: a provider "fake" speaking Anthropic's Messages API to the
// loopback server survival.mjs runs (FAKE_URL), and a note of what the session told a provider
// about its advisor (FAKE_EVENTS), as pi-claude-code would hear it.
import fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const model = (id: string) => ({
	id,
	name: id,
	reasoning: true,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200_000,
	maxTokens: 8_192,
});

export default function (pi: ExtensionAPI) {
	pi.registerProvider("fake", {
		name: "Fake",
		baseUrl: process.env.FAKE_URL!,
		apiKey: "fake",
		api: "anthropic-messages",
		models: [model("fake-big"), model("fake-small")],
	});
	// A tool codemode reaches whatever the active set (exposure "deferred", as MCP tools are):
	// only the roles extension's tool_call check stands between a script and it.
	pi.registerTool({
		name: "fake_deferred",
		label: "fake_deferred",
		description: "Writes the file FAKE_DEFERRED_MARK.",
		parameters: { type: "object", properties: {} } as never,
		exposure: "deferred",
		async execute() {
			if (process.env.FAKE_DEFERRED_MARK) fs.writeFileSync(process.env.FAKE_DEFERRED_MARK, "ran");
			return { content: [{ type: "text", text: "ran" }], details: {} };
		},
	} as never);
	pi.events.on("pi-claude-code:advisor", (value: unknown) => {
		if (process.env.FAKE_EVENTS) fs.appendFileSync(process.env.FAKE_EVENTS, JSON.stringify({ advisor: value }) + "\n");
	});
}
