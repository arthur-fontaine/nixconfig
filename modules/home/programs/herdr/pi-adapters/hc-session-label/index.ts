// What Herdr needs to know about a Pi session, through hc: the terminal is labelled with its
// session file (hc label <terminal> pi.session=<file>), and the hc parent it was started from is
// noted in the session (hc-terminal.ts). Herdr sets HC_TERMINAL_ID in the terminals it runs;
// elsewhere there is nothing to label.
import { execFile } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { HC_TERMINAL, noteParent } from "./hc-terminal.ts";

function label(terminal: string, value: string) {
	execFile("hc", ["label", terminal, `pi.session=${value}`], { timeout: 5000 }, () => {});
}

export default function (pi: ExtensionAPI) {
	const terminal = process.env.HC_TERMINAL_ID;
	if (!terminal) return;

	pi.on("session_start", async (_event, ctx) => {
		const file = ctx.sessionManager.getSessionFile();
		if (file) label(terminal, file);
		const noted = ctx.sessionManager.getEntries?.().some((e) => (e as { customType?: string }).customType === HC_TERMINAL);
		if (!noted)
			void noteParent(terminal).then((data) => {
				try {
					pi.appendEntry(HC_TERMINAL, data);
				} catch {}
			});
	});

	pi.on("session_shutdown", async () => label(terminal, ""));
}
