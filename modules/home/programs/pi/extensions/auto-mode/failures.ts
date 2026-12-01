// Classifier failures, kept whether or not PI_AUTO_MODE_DEBUG is set: a person who only saw a
// prompt ("too long for auto mode's check") can read afterwards what the classifier returned.
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";

export const MAX_BYTES = 256 * 1024;

export function recordFailure(file: string, record: Record<string, unknown>, max = MAX_BYTES): void {
	try {
		mkdirSync(path.dirname(file), { recursive: true });
		try {
			if (statSync(file).size > max) renameSync(file, `${file}.1`);
		} catch {}
		appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`);
	} catch {}
}
