// The Claude usage pi-claude-code attaches to each response, read back from the session
// files: a launchd tick sees it without any Pi running a poll, as the account's own answer
// to the last turn. Pi writes it in the assistant message's `diagnostics`; the line is long
// (the diagnostics carry the whole response), so only the tail of the newest files is read.
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { type UsageRecord } from "./poll.ts";
import { usageOf } from "./usage.ts";

export type Limits = { files?: number; tail?: number; maxAge?: number };
const FILES = 5;
const TAIL = 512 * 1024;
// A session untouched for longer has no turn newer than the poll's own interval.
const MAX_AGE = 15 * 60_000;

// The newest rate-limit diagnostic of these lines (a cut or foreign line is skipped), as the
// usage record, stamped with when the response came.
export function latestIn(lines: string[]): UsageRecord | undefined {
	let best: UsageRecord | undefined;
	for (const text of lines) {
		if (!text.includes("claude-code.rate-limit")) continue;
		let entry: { timestamp?: string; message?: { role?: string; diagnostics?: { type?: string; timestamp?: number }[] } };
		try {
			entry = JSON.parse(text);
		} catch {
			continue;
		}
		const usage = usageOf(entry.message);
		const windows = usage?.unifiedWindows;
		if (!windows) continue;
		const stamp = entry.message?.diagnostics?.findLast((d) => d?.type === "claude-code.rate-limit")?.timestamp;
		const at = typeof stamp === "number" ? stamp : Date.parse(entry.timestamp ?? "");
		if (Number.isNaN(at) || (best && at < best.at)) continue;
		best = {
			at,
			fiveHour: windows.five_hour ?? null,
			sevenDay: windows.seven_day ?? null,
			overageStatus: usage.overageStatus ?? null,
			usingOverage: usage.isUsingOverage === true,
		};
	}
	return best;
}

function tailLines(file: string, size: number, tail: number) {
	const fd = openSync(file, "r");
	try {
		const start = Math.max(0, size - tail);
		const buffer = Buffer.alloc(size - start);
		readSync(fd, buffer, 0, buffer.length, start);
		const lines = buffer.toString("utf8").split("\n");
		// A tail starting mid-file begins with the end of a line we can't parse.
		return start > 0 ? lines.slice(1) : lines;
	} finally {
		closeSync(fd);
	}
}

// The newest diagnostic among the last-modified sessions under <dir>/sessions/*/*.jsonl.
export function fromSessions(dir: string, now: number, limits: Limits = {}): UsageRecord | undefined {
	const root = path.join(dir, "sessions");
	const found: { file: string; mtime: number; size: number }[] = [];
	try {
		for (const project of readdirSync(root)) {
			let names: string[];
			try {
				names = readdirSync(path.join(root, project));
			} catch {
				continue;
			}
			for (const name of names) {
				if (!name.endsWith(".jsonl")) continue;
				const file = path.join(root, project, name);
				try {
					const s = statSync(file);
					if (now - s.mtimeMs <= (limits.maxAge ?? MAX_AGE)) found.push({ file, mtime: s.mtimeMs, size: s.size });
				} catch {}
			}
		}
	} catch {
		return undefined;
	}
	found.sort((a, b) => b.mtime - a.mtime);
	let best: UsageRecord | undefined;
	for (const { file, size } of found.slice(0, limits.files ?? FILES)) {
		try {
			const record = latestIn(tailLines(file, size, limits.tail ?? TAIL));
			if (record && (!best || record.at > best.at)) best = record;
		} catch {}
	}
	return best;
}
