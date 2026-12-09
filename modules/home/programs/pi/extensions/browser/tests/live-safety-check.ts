// Live check, not part of `node --test`: drives a local page in the person's browser
// through the real Claude in Chrome bridge (Claude Code's login, read-only, never
// printed) and makes the page move its own URL to longer and longer addresses, as
// Google Cloud's Log Analytics does once a query has run. After each long URL, a short
// one with a fresh nonce is the control.
//
//   node tests/live-safety-check.ts [--lengths 500,2000,...] [--stuck] [--soak <minutes>]
//
// --stuck then opens a second tab of the group on a static page, leaves the first
// on a blocked URL and tries the tab tools and the other tab, before shortening it again.
// --soak keeps one short address for that many minutes, past the extension's cache.
//
// Prints one line per call and a JSON summary. Exit 1 when a call was blocked by the
// extension's site check and our error doesn't say why and what to do; 2 when nothing
// was blocked (the check then proves nothing); 0 otherwise. Its own session scope and
// tab group; its tab is closed at the end.
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { loadCredentials } from "../../_shared/claude-api.ts";
import { BridgeWsClient, claudeAccountUuid } from "../bridge.ts";
import { type CallContext, callBrowserTool, tabContext } from "../calls.ts";
import { asToolError } from "../errors.ts";

const GENERIC = "Could not verify this site's safety category";
const arg = (name: string) => {
	const i = process.argv.indexOf(name);
	return i > 0 ? process.argv[i + 1] : undefined;
};
const lengths = (arg("--lengths") ?? "500,2000,2100,4100,8200,16400").split(",").map(Number);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The page polls the server for the path it should show and moves to it with
// history.replaceState: the URL changes under the extension, as an app's does.
let target = "/start";
const PAGE = `<!doctype html><title>pi safety probe</title><body style="font:20px system-ui">pi safety probe
<script>setInterval(async()=>{try{const t=await (await fetch("/next",{cache:"no-store"})).text();if(t&&t!==location.pathname+location.search)history.replaceState(null,"",t)}catch{}},250)</script>`;
const server = http.createServer((req, res) => {
	if (req.url?.startsWith("/static")) {
		res.writeHead(200, { "content-type": "text/html" });
		res.end("<!doctype html><title>pi safety probe, static</title>static");
		return;
	}
	if (req.url?.startsWith("/next")) {
		res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
		res.end(target);
		return;
	}
	res.writeHead(200, { "content-type": "text/html" });
	res.end(PAGE);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const client = new BridgeWsClient({
	credentials: async () => {
		const [{ accessToken }, accountUuid] = await Promise.all([loadCredentials(), claudeAccountUuid()]);
		return { accessToken, accountUuid };
	},
});
const sessionId = `pi-safety-probe-${randomUUID().slice(0, 8)}`;
// Printed so a tab left behind can be reached again (same session scope, same port).
console.log(`session ${sessionId}, page ${origin}`);
let tabGroupId: number | undefined;
const ctx: CallContext = {
	client,
	options: () => ({ sessionScope: { sessionId, ...(tabGroupId !== undefined && { tabGroupId }) }, onPermissionRequest: () => true }),
	onTabGroup: (id) => {
		tabGroupId = id;
	},
	// As a call Pi's auto-mode let through: the extension's permission checks lifted.
	permissionsFor: () => ({ permissionMode: "skip_all_permission_checks" }),
};

type Row = { step: string; urlLength: number; ok: boolean; error?: string };
const rows: Row[] = [];
async function call(step: string, tool: string, args: Record<string, unknown>, urlLength = 0) {
	try {
		const content = await callBrowserTool(tool, args, ctx);
		rows.push({ step, urlLength, ok: true });
		return content;
	} catch (error) {
		const message = asToolError(error).message;
		rows.push({ step, urlLength, ok: false, error: message });
		return undefined;
	} finally {
		const r = rows.at(-1)!;
		console.log(`${new Date().toISOString().slice(11, 19)} ${r.step.padEnd(14)} len=${String(r.urlLength).padStart(5)} ${r.ok ? "ok" : `BLOCKED: ${r.error!.slice(0, 160)}`}`);
	}
}
async function show(path: string, step: string) {
	target = path;
	await sleep(1200);
	await call(step, "computer", { action: "screenshot", tabId, scale: 0.2 }, origin.length + path.length);
}

let tabId: number | undefined;
let second: number | undefined;
try {
	const context = await callBrowserTool("tabs_context_mcp", { createIfEmpty: true }, ctx);
	tabId = tabContext(context)?.tabId;
	if (tabId === undefined) throw new Error("no tab in the probe's group");
	await call("navigate", "navigate", { url: `${origin}/start`, tabId }, origin.length + 6);
	await show(`/c?n=${randomUUID().slice(0, 8)}`, "control");
	const soak = Number(arg("--soak") ?? 0);
	if (soak > 0) {
		// One short, unchanging address for longer than the extension's 5-minute cache of
		// the check: waits and screenshots, as an agent watching a slow page does.
		const until = Date.now() + soak * 60_000;
		while (Date.now() < until)
			await call("soak", "browser_batch", { actions: [{ name: "computer", input: { action: "wait", duration: 10, tabId } }, { name: "computer", input: { action: "screenshot", tabId, scale: 0.2 } }] }, origin.length + target.length);
	}
	for (const length of lengths) {
		const head = `/p?n=${randomUUID().slice(0, 8)}&pad=`;
		await show(head + "a".repeat(Math.max(0, length - origin.length - head.length)), "long");
		await show(`/c?n=${randomUUID().slice(0, 8)}`, "control");
	}
	if (process.argv.includes("--stuck")) {
		// A second tab of the group on a static page, then the first one on a blocked
		// URL: which calls still get through, on either tab.
		const created = await call("stuck:create", "tabs_create_mcp", {});
		second = created && [...JSON.stringify(created).matchAll(/tab\s*_?id\D{0,6}(\d+)/gi)].map((m) => Number(m[1])).find((id) => id !== tabId);
		if (second !== undefined) await call("stuck:nav2", "navigate", { url: `${origin}/static`, tabId: second }, origin.length + 7);
		const head = `/p?n=${randomUUID().slice(0, 8)}&pad=`;
		target = head + "a".repeat(9000);
		await sleep(1200);
		await call("stuck:context", "tabs_context_mcp", {});
		await call("stuck:navigate", "navigate", { url: `${origin}/c?n=x`, tabId });
		if (second !== undefined) await call("stuck:other", "computer", { action: "screenshot", tabId: second, scale: 0.2 });
		await call("stuck:create2", "tabs_create_mcp", {});
		// Back to a short URL: the session's calls get through again at once (failures aren't cached).
		target = "/done";
		await sleep(1200);
		await call("recovered", "tabs_context_mcp", {});
	}
} finally {
	// A tab on a long URL can't be closed through the extension: shorten it first.
	target = "/done";
	await sleep(1200);
	if (second !== undefined) await call("close2", "tabs_close_mcp", { tabId: second });
	if (tabId !== undefined) await call("close", "tabs_close_mcp", { tabId });
	client.close();
	server.close();
}

const blocked = rows.filter((r) => !r.ok && r.error?.includes(GENERIC));
// Ours explains the 8,192-character limit and what to do; the extension's message alone doesn't.
const unexplained = blocked.filter((r) => !r.error!.includes("8,192 characters"));
const summary = {
	firstBlockedLength: blocked.find((r) => r.step === "long")?.urlLength,
	lastPassedLongLength: rows.filter((r) => r.step === "long" && r.ok).at(-1)?.urlLength,
	controlsBlocked: rows.filter((r) => r.step === "control" && !r.ok).length,
	blocked: blocked.length,
	unexplained: unexplained.length,
};
console.log(JSON.stringify(summary));
process.exit(blocked.length === 0 ? 2 : unexplained.length > 0 ? 1 : 0);
