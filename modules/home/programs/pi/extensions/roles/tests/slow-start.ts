// An extension ahead of roles, as hc-inbox is in a worker: its session_start takes a while, and
// meanwhile a message comes in and is sent as a user message (hc types a worker's brief as
// soon as its terminal is up), before roles' own session_start handler has run.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.on("session_start", () => {
		const message = process.env.EARLY_MESSAGE;
		if (message) setTimeout(() => pi.sendUserMessage(message), 100);
		return new Promise<void>((resolve) => setTimeout(resolve, Number(process.env.SLOW_START_MS ?? 3000)));
	});
}
