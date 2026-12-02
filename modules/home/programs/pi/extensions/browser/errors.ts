// How a failed browser call reads to the model: what Pi adds to the extension's or
// the transport's error so the next step is clear.
import { ToolError } from "./calls.ts";
import { BrowserNotConnectedError, DisconnectedMidCallError, ToolTimeoutError } from "./client.ts";

export function asToolError(error: unknown): Error {
	if (error instanceof ToolError || error instanceof BrowserNotConnectedError) return error;
	if (error instanceof ToolTimeoutError)
		return new ToolError(`${error.message}. The page or the browser may be unresponsive, or waiting for the person. Try a lighter operation (e.g. get_page_text instead of a screenshot), or ask the person to check the browser.`);
	if (error instanceof DisconnectedMidCallError)
		return new ToolError(`${error.message}. The extension may have restarted; check the page's state (e.g. get_page_text) before repeating an action, then retry.`);
	return error instanceof Error ? error : new Error(String(error));
}
