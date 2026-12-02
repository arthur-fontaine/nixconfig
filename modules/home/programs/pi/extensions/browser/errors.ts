// How a failed browser call reads to the model: what Pi adds to the extension's or
// the transport's error so the next step is clear.
import { ToolError } from "./calls.ts";
import { BrowserNotConnectedError, DisconnectedMidCallError, ToolTimeoutError } from "./client.ts";

// The extension (1.0.109) checks the address of the page in the session's tab with
// Anthropic's url_hash_check before every call, whatever the permission mode, and
// refuses the call when that check fails. Measured live (tests/live-safety-check.ts):
// an address of 8,192 characters passes, 8,193 fails, every time; on a two-tab group a
// call naming the other tab still passes. See README.md.
const SAFETY_BLOCK = "Could not verify this site's safety category";

export type ErrorContext = { tabId?: number; host?: string };

function explainSafetyBlock(message: string, where: ErrorContext = {}): string {
	const tab = where.tabId !== undefined ? `tab ${where.tabId}${where.host ? ` (${where.host})` : ""}` : "the session's tab";
	return `${message}

Pi: before each call, Claude in Chrome checks the address of the page open in ${tab} with Anthropic's service, and refuses the call when the check fails. Retrying won't help while that page stays open: calls on that tab are refused, navigate and tabs_close_mcp included, and so are the calls that name no tab (tabs_context_mcp, tabs_create_mcp) when it is this session's first tab. Calls on another tab of this session still work. Two causes:
- The page's address is longer than 8,192 characters, which the check never passes: web apps that keep their state in the address get there (Google Cloud's Log Analytics once a query has run). Ask the person to open a shorter address in that tab (the same page without its query state) or to close it; calls work again at once.
- The extension can't get the check done, whatever the address: ask the person to check that the Claude in Chrome side panel is signed in, and that nothing (an ad blocker, a VPN, a firewall) blocks api.anthropic.com.`;
}

export function asToolError(error: unknown, where?: ErrorContext): Error {
	if (error instanceof ToolError && error.message.includes(SAFETY_BLOCK)) return new ToolError(explainSafetyBlock(error.message, where));
	if (error instanceof ToolError || error instanceof BrowserNotConnectedError) return error;
	if (error instanceof ToolTimeoutError)
		return new ToolError(`${error.message}. The page or the browser may be unresponsive, or waiting for the person. Try a lighter operation (e.g. get_page_text instead of a screenshot), or ask the person to check the browser.`);
	if (error instanceof DisconnectedMidCallError)
		return new ToolError(`${error.message}. The extension may have restarted; check the page's state (e.g. get_page_text) before repeating an action, then retry.`);
	return error instanceof Error ? error : new Error(String(error));
}
