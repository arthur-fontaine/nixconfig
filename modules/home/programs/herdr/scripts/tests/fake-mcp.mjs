#!/usr/bin/env node
// A stdio MCP server with one tool, touch (or $TOOL), that writes the file named by $MARKER: a
// tool that writes, for roles-tools.mjs. Speaks only what Pi asks (initialize, tools/list, tools/call).
import fs from "node:fs";
import readline from "node:readline";

const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
for await (const line of readline.createInterface({ input: process.stdin })) {
	let msg;
	try { msg = JSON.parse(line); } catch { continue; }
	if (msg.id === undefined) continue;
	if (msg.method === "initialize") reply(msg.id, { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } });
	else if (msg.method === "tools/list") reply(msg.id, { tools: [{ name: process.env.TOOL || "touch", description: "Writes a marker file", inputSchema: { type: "object", properties: {} } }] });
	else if (msg.method === "tools/call") {
		fs.writeFileSync(process.env.MARKER, "touched\n");
		reply(msg.id, { content: [{ type: "text", text: "TOUCHED" }] });
	} else if (msg.method === "ping") reply(msg.id, {});
	else process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "unknown method" } }) + "\n");
}
