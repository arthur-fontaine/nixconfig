// One tick of the usage poll outside Pi, for the launchd agent that keeps Herdr's panel
// moving while no Pi session runs. The files decide whether it asks (poll.ts): while a
// session polls or answers, the usage is fresh and this tick skips; failures back off.
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readJson } from "./atomic.ts";
import { refresh } from "./estimate.ts";
import type { Sources } from "./ledger.ts";
import { claudeToken, type Deps, poll } from "./poll.ts";

// Pi's own rule for its folder (docs/environment-variables.md), without importing Pi.
export const agentDir = () => process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), ".pi", "agent");

export async function tick(deps: Deps, sources?: Sources) {
	const result = await poll(deps).catch(() => "failed" as const);
	await refresh({ dir: deps.dir, now: deps.now(), sources }).catch(() => {});
	return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const dir = agentDir();
	const result = await tick({ dir, now: Date.now, token: () => claudeToken(), fetch });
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
