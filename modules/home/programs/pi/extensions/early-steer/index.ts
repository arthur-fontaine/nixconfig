// A steer reaches the model before the next call of a running codemode script, not after
// the script. Claude Code hands a queued message to the model once the current tool calls
// end; a codemode script is one call holding many, so a steer waited for all of them. Here
// the script's next nested call is not run once a steer waits: the script ends on it, and
// the steer follows its result. The call running when the steer came finishes first, as a
// tool call does in Claude Code.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { cutNote, NOT_RUN, SteerWatch } from "./watch.ts";

export default function (pi: ExtensionAPI) {
	const watch = new SteerWatch();

	// Every user message queued as a steer passes here: typed (Enter during a run), RPC's
	// steer, and an extension's sendUserMessage (hc-inbox, remote-control). A follow-up waits
	// for the run, so it never cuts a script.
	pi.on("input", (event) => {
		if (event.streamingBehavior === "steer") watch.queued();
	});

	// Pi hands queued steers to the model as user messages, then the model answers.
	pi.on("message_start", (event) => {
		if (event.message.role === "user") watch.delivered();
		else if (event.message.role === "assistant") watch.responding();
	});

	pi.on("agent_settled", () => watch.reset());

	// Loaded before auto-mode (default.nix), so a call held back here costs no classifier call.
	pi.on("tool_call", (event, ctx) => {
		if (!event.parentToolCallId || !watch.cuts(event.parentToolCallId, ctx.hasPendingMessages())) return undefined;
		return { block: true, reason: NOT_RUN };
	});

	// A script can catch the refusal (try/catch, allSettled) and return as if it went fine:
	// the model hears it from the result itself.
	pi.on("tool_result", (event) => {
		if (event.parentToolCallId) return undefined;
		const count = watch.takeCut(event.toolCallId);
		if (count === 0) return undefined;
		return { content: [...event.content, { type: "text", text: cutNote(count) }] };
	});
}
