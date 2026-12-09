// `@<session>` in the editor: completes the names of recent Pi sessions next to Pi's file
// completions. The chosen @name stays in the text, which goes to this session's agent as a
// reference. Nothing is sent to another session: hc is the only messenger between agents.
import path from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem, AutocompleteProvider } from "@earendil-works/pi-tui";
import { matchingPeers, mentionAt } from "./mentions.ts";
import { mainSessionOnly } from "../_shared/main-session.ts";
import { recentSessions } from "../_shared/sessions.ts";

export default function mentions(host: ExtensionAPI) {
	const pi = mainSessionOnly(host);
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		const sessionsDir = path.join(getAgentDir(), "sessions");
		ctx.ui.addAutocompleteProvider((current): AutocompleteProvider => {
			const ours = new WeakSet<AutocompleteItem>();
			// Pi's provider is a class: its methods are passed on one by one, not spread.
			return {
				shouldTriggerFileCompletion: current.shouldTriggerFileCompletion?.bind(current),
				triggerCharacters: [...new Set([...(current.triggerCharacters ?? []), "@"])],
				async getSuggestions(lines, cursorLine, cursorCol, options) {
					const token = mentionAt(lines[cursorLine] ?? "", cursorCol);
					const theirs = current.getSuggestions(lines, cursorLine, cursorCol, options);
					if (!token) return theirs;
					const peers = recentSessions(sessionsDir, Date.now(), ctx.sessionManager.getSessionFile());
					const items = matchingPeers(peers, token).map((p) => {
						const item = { value: `@${p.name}`, label: `@${p.name}`, description: ["session", p.cwd].filter(Boolean).join(" · ") };
						ours.add(item);
						return item;
					});
					const files = await theirs;
					if (items.length === 0) return files;
					return { prefix: token, items: [...items, ...(files?.prefix === token ? files.items : [])] };
				},
				applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
					if (!ours.has(item)) return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
					const line = lines[cursorLine] ?? "";
					const start = cursorCol - prefix.length;
					const next = [...lines];
					next[cursorLine] = `${line.slice(0, start)}${item.value} ${line.slice(cursorCol)}`;
					return { lines: next, cursorLine, cursorCol: start + item.value.length + 1 };
				},
			};
		});
	});
}
