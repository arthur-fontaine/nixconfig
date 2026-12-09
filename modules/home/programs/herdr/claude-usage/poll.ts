// Claude usage asked of the account itself, so Herdr's panel moves while no agent works.
// The launchd agent (idle.ts) is the one asker; the attempt file says when the account was last
// asked and until when it must not be, and a lock (created exclusively) lets only one process
// ask at a time. A turn's usage, adopted from the session files, counts as fresh usage.
import { execFile } from "node:child_process";
import { unlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { claim, readJson, writeAtomic } from "./atomic.ts";
import type { Window } from "./usage.ts";

// The endpoint's limit is per login, shared with Claude Code's own /usage, and a 429 locks it
// for about an hour, longer if asked again meanwhile (anthropics/claude-code#31637,
// pingdotgg/t3code#40044 and #37053; observed, not documented). So: rarely, and a 429 is
// waited out in full.
export const INTERVAL = 10 * 60_000;
const MAX_BACKOFF = 3 * 60 * 60_000;
const LOCKOUT = 60 * 60_000;
// The file is stamped after the keychain and the request, so the launchd agent's next tick,
// one interval after this one started, finds it a few seconds short of the interval.
export const SLACK = 60_000;
const ENDPOINT = "https://api.anthropic.com/api/oauth/usage";

export type UsageRecord = {
	at: number;
	fiveHour: Window | null;
	sevenDay: Window | null;
	overageStatus: string | null;
	usingOverage: boolean;
};

// `reason` says why the last attempt failed (no-token, http-<status>, no-windows, error), for
// whoever reads the file; never anything of the credentials.
type Attempt = { at: number; failures: number; reason?: string; until?: number };

export type Deps = {
	// Where the usage and the attempt are kept (~/.local/state/herdr).
	dir: string;
	// Pi's agent folder: the sessions read back, and the old attempt file whose 429 wait still counts.
	agentDir: string;
	now: () => number;
	token: () => Promise<string | null>;
	fetch: typeof fetch;
};

const files = (dir: string) => ({
	usage: path.join(dir, "claude-usage.json"),
	attempt: path.join(dir, "claude-usage.poll.json"),
	lock: path.join(dir, "claude-usage.poll.lock"),
});

export function writeUsage(dir: string, record: UsageRecord) {
	writeAtomic(files(dir).usage, record);
}

// The wait after an attempt: the interval, doubled for each failure in a row.
export function waitAfter(attempt: Attempt | null) {
	if (!attempt) return 0;
	return Math.min(INTERVAL * 2 ** Math.min(attempt.failures, 10), MAX_BACKOFF);
}

// Until when a 429 holds: its Retry-After (seconds or a date), else an hour doubled for each
// failure in a row, up to the cap.
export function lockoutUntil(retryAfter: string | null, failures: number, now: number) {
	if (retryAfter) {
		const seconds = Number(retryAfter);
		const until = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(retryAfter);
		if (!Number.isNaN(until)) return Math.max(until, now + INTERVAL);
	}
	return now + Math.min(LOCKOUT * 2 ** Math.min(failures - 1, 10), MAX_BACKOFF);
}

export function due(dir: string, now: number, agentDir: string) {
	const f = files(dir);
	// Pi sessions started before the move still poll with the old code and keep their 429 wait
	// in Pi's folder: while it holds, asking again would extend the account's lockout.
	const legacy = readJson<Attempt>(files(agentDir).attempt);
	if (typeof legacy?.until === "number" && now < legacy.until) return false;
	const usage = readJson<Partial<UsageRecord>>(f.usage);
	if (usage?.at && now - usage.at < INTERVAL - SLACK) return false;
	const attempt = readJson<Attempt>(f.attempt);
	if (!attempt) return true;
	if (typeof attempt.until === "number") return now >= attempt.until;
	return now - attempt.at >= waitAfter(attempt) - SLACK;
}


// The endpoint's windows: utilization 0–100 and an ISO reset, as Claude Code's /usage reads
// them; the record keeps the response headers' units (0–1, epoch seconds). Newer bodies
// also list rows in limits[], keyed by kind.
function windowOf(raw: unknown): Window | null {
	const w = raw as { utilization?: unknown; percent_used?: unknown; resets_at?: unknown } | null;
	if (!w || typeof w !== "object") return null;
	const percent = typeof w.utilization === "number" ? w.utilization : typeof w.percent_used === "number" ? w.percent_used : null;
	if (percent === null) return null;
	const resets = typeof w.resets_at === "string" ? Date.parse(w.resets_at) : NaN;
	return { utilization: percent / 100, ...(Number.isNaN(resets) ? {} : { resetsAt: Math.round(resets / 1000) }) };
}

export function recordOf(body: unknown, previous: Partial<UsageRecord> | null, now: number): UsageRecord | null {
	const b = (body ?? {}) as { five_hour?: unknown; seven_day?: unknown; limits?: { kind?: string }[] };
	const row = (kind: string) => (Array.isArray(b.limits) ? b.limits.find((l) => l?.kind === kind) : undefined);
	const fiveHour = windowOf(b.five_hour) ?? windowOf(row("session"));
	const sevenDay = windowOf(b.seven_day) ?? windowOf(row("weekly_all"));
	if (!fiveHour && !sevenDay) return null;
	// Overage is only in a response's headers; the last turn's word on it stands.
	return {
		at: now,
		fiveHour,
		sevenDay,
		overageStatus: previous?.overageStatus ?? null,
		usingOverage: previous?.usingOverage === true,
	};
}

type Failure = { reason: string; retryAfter?: string | null };

async function ask(deps: Deps, previous: Partial<UsageRecord> | null): Promise<UsageRecord | Failure> {
	const token = await deps.token();
	if (!token) return { reason: "no-token" };
	const response = await deps.fetch(ENDPOINT, {
		headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", "User-Agent": "herdr-claude-usage" },
		signal: AbortSignal.timeout(15_000),
	});
	if (!response.ok) return { reason: `http-${response.status}`, retryAfter: response.headers.get("retry-after") };
	return recordOf(await response.json(), previous, deps.now()) ?? { reason: "no-windows" };
}

// One tick: asks the account if no session has lately, and says whether it did.
export async function poll(deps: Deps): Promise<"skipped" | "written" | "failed"> {
	const f = files(deps.dir);
	if (!due(deps.dir, deps.now(), deps.agentDir) || !claim(f.lock, deps.now())) return "skipped";
	try {
		// Another session may have written between the check and the claim.
		if (!due(deps.dir, deps.now(), deps.agentDir)) return "skipped";
		const previous = readJson<Partial<UsageRecord>>(f.usage);
		const record = await ask(deps, previous).catch((): Failure => ({ reason: "error" }));
		if ("reason" in record) {
			const failures = (readJson<Attempt>(f.attempt)?.failures ?? 0) + 1;
			const now = deps.now();
			const attempt: Attempt = { at: now, failures, reason: record.reason };
			if (record.reason === "http-429") attempt.until = lockoutUntil(record.retryAfter ?? null, failures, now);
			writeAtomic(f.attempt, attempt);
			return "failed";
		}
		writeAtomic(f.attempt, { at: deps.now(), failures: 0 });
		writeUsage(deps.dir, record);
		return "written";
	} finally {
		try {
			unlinkSync(f.lock);
		} catch {}
	}
}

// Claude Code's OAuth login, which Claude Code's CLI keeps refreshed: the macOS keychain,
// or ~/.claude/.credentials.json elsewhere. An expired token is left for Claude Code to renew.
export async function claudeToken(now = Date.now()): Promise<string | null> {
	const text =
		process.platform === "darwin"
			? await new Promise<string | null>((resolve) =>
					execFile("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"], { timeout: 5000 }, (error, stdout) =>
						resolve(error ? null : stdout),
					),
				)
			: await readFile(path.join(homedir(), ".claude", ".credentials.json"), "utf8").catch(() => null);
	return tokenOf(text, now);
}

export function tokenOf(text: string | null, now: number) {
	try {
		const oauth = (JSON.parse(text ?? "") as { claudeAiOauth?: { accessToken?: string; expiresAt?: number } }).claudeAiOauth;
		if (!oauth?.accessToken) return null;
		if (typeof oauth.expiresAt === "number" && oauth.expiresAt <= now) return null;
		return oauth.accessToken;
	} catch {
		return null;
	}
}
