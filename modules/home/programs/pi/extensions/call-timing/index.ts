// When a call starts running, as a session entry, for whoever shows the elapsed time of a
// running call (Herdr's Info panel reads it from the session file): the last hook before Pi runs
// the tool. Loaded after auto-mode (the manifest's order), so an approval wait isn't counted.
// Never blocks the call; a step of a script (parentToolCallId) has no row of its own.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const CALL_START = "call-start";

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", (event) => {
		if ((event as { parentToolCallId?: string }).parentToolCallId) return;
		try {
			pi.appendEntry(CALL_START, { toolCallId: event.toolCallId, at: Date.now() });
		} catch {}
	});
}
