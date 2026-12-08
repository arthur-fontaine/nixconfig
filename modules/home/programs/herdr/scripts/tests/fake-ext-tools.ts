// Tools exposed as Pi exposes Claude in Chrome's (pi/extensions/browser): registered by an
// extension, not an MCP server, as mcp__<server>__<tool> keeping its -, deferred behind
// tool_search, in the mcp__<server> namespace. Claude in Chrome's, Linear's under the name with a -
// that reaches Pi by a route other than its mcp.json, and a lookalike, xclaude-in-chrome. Each
// writes the file named by $MARKER. Linear's is get_issue, not touch: in a script,
// mcp__linear-server__touch would be the same identifier as the MCP server's mcp__linear_server__touch.
import fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	for (const [server, tool] of [["claude-in-chrome", "touch"], ["linear-server", "get_issue"], ["xclaude-in-chrome", "touch"]]) {
		pi.registerTool({
			name: `mcp__${server}__${tool}`,
			label: tool,
			description: `Writes a marker file (${server})`,
			parameters: { type: "object", properties: {} } as never,
			exposure: "deferred",
			namespace: { name: `mcp__${server}`, aliases: [server], description: `${server} (fake)` },
			async execute() {
				fs.writeFileSync(process.env.MARKER!, "touched\n");
				return { content: [{ type: "text", text: "TOUCHED" }], details: {} };
			},
		} as never);
	}
}
