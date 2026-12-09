// `@<session>` in the editor: reading the word being typed and filtering session names.

import type { Peer } from "../_shared/sessions.ts";

export type { Peer };

// The `@…` word ending at the cursor, as Pi's own file completion reads it.
export function mentionAt(line: string, col: number): string | undefined {
	const match = /(?:^|\s)(@[^\s@]*)$/.exec(line.slice(0, col));
	return match?.[1];
}

export function matchingPeers(peers: Peer[], token: string): Peer[] {
	const query = token.slice(1).toLowerCase();
	return peers
		.filter((p) => p.name.toLowerCase().startsWith(query))
		.sort((a, b) => Number(a.unnamed ?? false) - Number(b.unnamed ?? false) || a.name.localeCompare(b.name));
}
