// One tick, for the launchd agent herdr-claude-usage that keeps Herdr's panel moving (once a
// minute). It first takes in the usage of the latest turn, read back from Pi's session files
// (diagnostics.ts); then the poll asks the account, but the files decide
// whether it does (poll.ts): a fresh usage, a turn's or a poll's, makes it skip, so the
// account is still asked about every 10 min at most; failures back off.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readJson } from "./atomic.ts";
import { fromSessions } from "./diagnostics.ts";
import { claudeToken, type Deps, poll, writeUsage } from "./poll.ts";

// Pi's own rule for its folder (docs/environment-variables.md), without importing Pi: the only
// link to Pi is the session files read from it (diagnostics.ts).
export const agentDir = () => process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), ".pi", "agent");
// The usage and its attempt: Herdr's own state.
export const stateDir = () => process.env.HERDR_CLAUDE_USAGE_DIR ?? path.join(homedir(), ".local", "state", "herdr");

// A turn newer than the usage file replaces it. Nothing is written otherwise.
function adopt(deps: Deps) {
	try {
		const turn = fromSessions(deps.agentDir, deps.now());
		const current = readJson<{ at?: number }>(path.join(deps.dir, "claude-usage.json"));
		if (!turn || turn.at <= (current?.at ?? 0)) return false;
		writeUsage(deps.dir, turn);
		return true;
	} catch {
		return false;
	}
}

export async function tick(deps: Deps) {
	const adopted = adopt(deps);
	const result = await poll(deps).catch(() => "failed" as const);
	return result === "skipped" && adopted ? ("adopted" as const) : result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const dir = stateDir();
	mkdirSync(dir, { recursive: true });
	const result = await tick({ dir, agentDir: agentDir(), now: Date.now, token: () => claudeToken(), fetch });
	// Only failures are logged, so the ticks don't grow the log while all is well. No token
	// (the keychain unreadable from here, or Claude Code's login expired) isn't an error of
	// this process: it exits cleanly and the next tick tries again after the backoff.
	if (result === "failed") {
		const attempt = readJson<{ failures?: number; reason?: string; until?: number }>(path.join(dir, "claude-usage.poll.json"));
		const until = attempt?.until ? `, waiting until ${new Date(attempt.until).toISOString()}` : "";
		console.error(`${new Date().toISOString()} failed: ${attempt?.reason ?? "?"} (${attempt?.failures ?? "?"} in a row${until})`);
		if (attempt?.reason !== "no-token") process.exitCode = 1;
	} else if (process.stdout.isTTY) console.log(result);
}
