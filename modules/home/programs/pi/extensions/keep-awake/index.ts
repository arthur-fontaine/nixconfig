// keep-awake for Pi: the Mac doesn't idle-sleep while a run is going, as before Dec 2, when it
// never slept. Asleep, the Claude Code stream dies: pi-claude-code's 180 s event timer counts the
// sleep and fires on waking ("Claude Code stream timed out"), and a zero-token "Incomplete Claude
// Code response" can end the run for good. The display still sleeps, and a closed lid or a sleep
// asked for still sleeps the Mac.
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const CAFFEINATE = "/usr/bin/caffeinate";

export default function (pi: ExtensionAPI) {
	let holder: ChildProcess | undefined;

	function hold() {
		if (holder || process.platform !== "darwin" || !fs.existsSync(CAFFEINATE)) return;
		// -i: no idle system sleep. -w: caffeinate ends with Pi, even when Pi is killed or crashes.
		const child = spawn(CAFFEINATE, ["-i", "-w", String(process.pid)], { stdio: "ignore" });
		child.on("error", () => {});
		child.on("exit", () => {
			if (holder === child) holder = undefined;
		});
		child.unref();
		holder = child;
	}

	function release() {
		holder?.kill();
		holder = undefined;
	}

	pi.on("agent_start", async () => hold());
	// Not agent_end: a retry's backoff, a compaction retry and queued messages run after it, and a
	// sleep in a retry's backoff would cut the next attempt the same way.
	pi.on("agent_settled", async () => release());
	pi.on("session_shutdown", async () => release());
}
