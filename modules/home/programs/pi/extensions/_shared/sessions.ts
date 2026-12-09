// The names of the Pi sessions worked in recently, read from Pi's own session files. Pi knows
// nothing of Herdr or hc (A6): which of them are alive, and their hc terminal, wait for the
// hc-session-directory adapter (E34).
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export interface Peer {
	name: string;
	cwd: string;
	unnamed?: boolean;
}

const RECENT_MS = 24 * 60 * 60 * 1000;
const MAX_FILES = 40;

// The last `session_info` entry of a session file holds its current name.
export function sessionName(jsonl: string): string | undefined {
	let name: string | undefined;
	for (const line of jsonl.split("\n")) {
		if (!line.includes('"session_info"')) continue;
		try {
			const entry = JSON.parse(line);
			if (entry.type === "session_info") name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : undefined;
		} catch {}
	}
	return name;
}

const cache = new Map<string, { mtimeMs: number; peer?: Peer }>();

export function recentSessions(sessionsDir: string, now: number, currentFile?: string): Peer[] {
	const files: { file: string; mtimeMs: number }[] = [];
	try {
		for (const dir of readdirSync(sessionsDir)) {
			let names: string[];
			try {
				names = readdirSync(path.join(sessionsDir, dir));
			} catch {
				continue;
			}
			for (const n of names) {
				if (!n.endsWith(".jsonl")) continue;
				const file = path.join(sessionsDir, dir, n);
				try {
					const { mtimeMs } = statSync(file);
					if (now - mtimeMs <= RECENT_MS && file !== currentFile) files.push({ file, mtimeMs });
				} catch {}
			}
		}
	} catch {
		return [];
	}
	files.sort((a, b) => b.mtimeMs - a.mtimeMs);
	const peers = new Map<string, Peer>();
	for (const { file, mtimeMs } of files.slice(0, MAX_FILES)) {
		let hit = cache.get(file);
		if (hit?.mtimeMs !== mtimeMs) {
			let peer: Peer | undefined;
			try {
				const jsonl = readFileSync(file, "utf8");
				const name = sessionName(jsonl);
				const cwd = JSON.parse(jsonl.slice(0, jsonl.indexOf("\n")))?.cwd;
				if (name) peer = { name, cwd: typeof cwd === "string" ? cwd : "" };
			} catch {}
			hit = { mtimeMs, peer };
			cache.set(file, hit);
		}
		if (hit.peer && !peers.has(hit.peer.name)) peers.set(hit.peer.name, hit.peer);
	}
	return [...peers.values()];
}
