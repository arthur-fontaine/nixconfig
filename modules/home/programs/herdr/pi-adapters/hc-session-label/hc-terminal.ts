// The session's terminal and the hc parent it was started from (with the parent's session
// file, when Pi runs there): herdr's token-report.mjs groups a worker's spend under its thread by it.
import { execFile } from "node:child_process";

export const HC_TERMINAL = "hc-terminal";

type Terminal = { parent?: string | null; labels?: Record<string, string> };

function hcGet(terminal: string): Promise<Terminal | undefined> {
	return new Promise((resolve) =>
		execFile("hc", ["get", terminal, "--json"], { timeout: 5000 }, (error, stdout) => {
			try {
				resolve(error ? undefined : JSON.parse(stdout));
			} catch {
				resolve(undefined);
			}
		}),
	);
}

export async function noteParent(terminal: string, get: (t: string) => Promise<Terminal | undefined> = hcGet) {
	const parent = (await get(terminal))?.parent ?? null;
	const parentSession = parent ? ((await get(parent))?.labels?.["pi.session"] ?? null) : null;
	return { terminal, parent, parentSession };
}

