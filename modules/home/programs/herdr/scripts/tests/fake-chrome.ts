// A tool exposed as Pi exposes Claude in Chrome's (pi/extensions/browser): registered by an
// extension, not an MCP server, as mcp__claude-in-chrome__<tool>, deferred behind tool_search, in
// the mcp__claude-in-chrome namespace. Its one tool writes the file named by $MARKER.
import fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "mcp__claude-in-chrome__touch",
		label: "touch",
		description: "Writes a marker file",
		parameters: { type: "object", properties: {} } as never,
		exposure: "deferred",
		namespace: { name: "mcp__claude-in-chrome", aliases: ["claude-in-chrome"], description: "Claude in Chrome (fake)" },
		async execute() {
			fs.writeFileSync(process.env.MARKER!, "touched\n");
			return { content: [{ type: "text", text: "TOUCHED" }], details: {} };
		},
	} as never);
}
