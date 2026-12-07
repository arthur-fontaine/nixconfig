// What Herdr's Info panel reads about a Pi session: the terminal is labelled with its
// session file (hc label <terminal> pi.session=<file>), and the Claude usage is kept in
// ~/.pi/agent/claude-usage.json, account-wide: from each response, and asked of the
// account at most every 10 min between them (poll.ts); the launchd agent running idle.ts
// asks the same way while no Pi runs. Each window
// also carries an estimate of the tokens left, fitted from its history (estimate.ts).
import { execFile } from "node:child_process";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { claudeToken, INTERVAL, poll, writeUsage } from "./poll.ts";
import { refresh } from "./estimate.ts";
import { usageOf } from "./usage.ts";
import { HC_TERMINAL, noteParent } from "./hc-terminal.ts";

export const CALL_START = "call-start";

// Herdr sets HC_TERMINAL_ID in the terminals it runs; elsewhere there is nothing to label.
function label(value: string) {
	const terminal = process.env.HC_TERMINAL_ID;
	if (!terminal) return;
	execFile("hc", ["label", terminal, `pi.session=${value}`], { timeout: 5000 }, () => {});
}

// Kept on globalThis so /reload, which re-runs this file in the same process, replaces
// the timer instead of adding one.
const TIMER = Symbol.for("pi.herdr-session.usage-timer");
const slot = globalThis as Record<symbol, NodeJS.Timeout | undefined>;

function startPolling() {
	clearInterval(slot[TIMER]);
	const deps = { dir: getAgentDir(), now: Date.now, token: () => claudeToken(), fetch };
	// The estimate refreshes after the poll, every few minutes, by one session at a time.
	const tick = () =>
		void poll(deps)
			.catch(() => {})
			.then(() => refresh({ dir: deps.dir, now: Date.now() }))
			.catch(() => {});
	// Ticks a few times per interval, at a random phase, so the sessions' claims spread out;
	// the files decide whether a tick asks.
	setTimeout(tick, Math.random() * 5000).unref();
	slot[TIMER] = setInterval(tick, INTERVAL / 4 + Math.random() * 2000);
	slot[TIMER].unref();
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		const file = ctx.sessionManager.getSessionFile();
		if (file) label(file);
		const terminal = process.env.HC_TERMINAL_ID;
		const noted = ctx.sessionManager.getEntries?.().some((e) => (e as { customType?: string }).customType === HC_TERMINAL);
		if (terminal && !noted)
			void noteParent(terminal).then((data) => {
				try {
					pi.appendEntry(HC_TERMINAL, data);
				} catch {}
			});
		startPolling();
	});

	pi.on("session_shutdown", async () => {
		label("");
		clearInterval(slot[TIMER]);
		slot[TIMER] = undefined;
	});

	// When a call starts running, for the Info panel's elapsed time: the last hook before Pi runs
	// the tool. Loaded after auto-mode (the manifest's order), so an approval wait isn't counted.
	// Never blocks the call; a step of a script (parentToolCallId) has no row of its own.
	pi.on("tool_call", (event) => {
		if ((event as { parentToolCallId?: string }).parentToolCallId) return;
		try {
			pi.appendEntry(CALL_START, { toolCallId: event.toolCallId, at: Date.now() });
		} catch {}
	});

	pi.on("message_end", async (event) => {
		if ((event.message as { role?: string }).role !== "assistant") return;
		const usage = usageOf(event.message);
		const windows = usage?.unifiedWindows;
		if (!windows) return;
		const record = {
			at: Date.now(),
			fiveHour: windows.five_hour ?? null,
			sevenDay: windows.seven_day ?? null,
			overageStatus: usage.overageStatus ?? null,
			usingOverage: usage.isUsingOverage === true,
		};
		try {
			writeUsage(getAgentDir(), record);
		} catch {}
	});
}
