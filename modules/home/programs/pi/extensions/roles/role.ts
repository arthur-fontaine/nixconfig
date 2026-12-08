// A role definition: a markdown file whose frontmatter sets how a session runs and whose body
// is the instruction given at every turn. The fields follow the roles of the threads model:
//
//   ---
//   name: worker            (default: the file's name)
//   model: claude-sonnet-5  (an id, or provider/id)
//   effort: medium          (Pi's thinking level)
//   tools: [codemode, read, bash, mcp__*]   (an allow-list; globs with *; absent: all;
//                                            only !exclusions, like [!edit, !write]: all but those)
//   advisor: off            (off, or an advisor model)
//   compactAt: 400k         (compact once the context reaches it)
//   bash:                   (the commands bash may run, see bashRefusal; absent: any)
//     - git [-C *] status **
//     - "!git ** --output* **"
//   ---
//   The instruction.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type Role = {
	name: string;
	file: string;
	model?: string;
	effort?: string;
	tools?: string[];
	advisor?: string;
	compactAt?: number;
	/** Command patterns bash may run (see bashRefusal); undefined: any command. */
	bash?: string[];
	prompt: string;
	/** Every frontmatter field, for other extensions (the "role" event): cacheWarm: off, say. */
	fields?: Record<string, string | string[]>;
};

/** "100k", "1.5M", "40000" as tokens; anything else is undefined. */
export function tokens(value: unknown): number | undefined {
	if (typeof value === "number") return value > 0 ? value : undefined;
	const m = /^\s*(\d+(?:\.\d+)?)\s*([kKmM]?)\s*$/.exec(String(value ?? ""));
	if (!m) return undefined;
	const n = Number(m[1]) * (m[2].toLowerCase() === "k" ? 1e3 : m[2].toLowerCase() === "m" ? 1e6 : 1);
	return n > 0 ? Math.round(n) : undefined;
}

function scalar(raw: string): string {
	const v = raw.trim();
	return /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v;
}

/** The frontmatter's key: value lines, with lists as [a, b] or "- a" lines below the key. */
export function frontmatter(text: string): { fields: Record<string, string | string[]>; body: string } {
	const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
	if (!m) return { fields: {}, body: text };
	const fields: Record<string, string | string[]> = {};
	let list: string[] | null = null;
	for (const line of m[1].split(/\r?\n/)) {
		if (!line.trim() || line.trim().startsWith("#")) continue;
		const item = /^\s+-\s+(.*)$/.exec(line);
		if (item && list) {
			list.push(scalar(item[1]));
			continue;
		}
		const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
		if (!kv) throw new Error(`unreadable frontmatter line: ${line}`);
		const value = kv[2].trim();
		if (value === "") fields[kv[1]] = list = [];
		else if (value.startsWith("[") && value.endsWith("]")) {
			fields[kv[1]] = value.slice(1, -1).split(",").map(scalar).filter(Boolean);
			list = null;
		} else {
			fields[kv[1]] = scalar(value);
			list = null;
		}
	}
	return { fields, body: m[2] };
}

export function parseRole(text: string, file: string): Role {
	const { fields, body } = frontmatter(text);
	const str = (k: string) => (typeof fields[k] === "string" && fields[k] !== "" ? (fields[k] as string) : undefined);
	const tools = fields.tools === undefined ? undefined : Array.isArray(fields.tools) ? fields.tools : String(fields.tools).split(/[\s,]+/).filter(Boolean);
	const compactAt = fields.compactAt === undefined ? undefined : tokens(fields.compactAt);
	if (fields.compactAt !== undefined && compactAt === undefined) throw new Error(`${file}: compactAt must be tokens, like 100k`);
	const bash = fields.bash === undefined ? undefined : Array.isArray(fields.bash) ? fields.bash : [fields.bash];
	for (const p of bash ?? []) {
		try {
			commandPattern(p.replace(/^!/, ""));
		} catch (e) {
			throw new Error(`${file}: bash: ${(e as Error).message}`);
		}
	}
	return {
		name: str("name") ?? path.basename(file, ".md"),
		file,
		model: str("model"),
		effort: str("effort"),
		tools,
		advisor: str("advisor"),
		compactAt,
		bash,
		prompt: body.trim(),
		fields,
	};
}

const expand = (p: string) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p);

/** The role of that name in the first folder that defines it (<name>.md, or a name: field). */
export function findRole(name: string, paths: string[]): Role | undefined {
	for (const dir of paths.map(expand)) {
		let files: string[];
		try {
			files = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
		} catch {
			continue;
		}
		const byFile = files.find((f) => f === `${name}.md`);
		if (byFile) return parseRole(fs.readFileSync(path.join(dir, byFile), "utf8"), path.join(dir, byFile));
		for (const f of files) {
			const role = parseRole(fs.readFileSync(path.join(dir, f), "utf8"), path.join(dir, f));
			if (role.name === name) return role;
		}
	}
	return undefined;
}

const matches = (pattern: string, tool: string) =>
	pattern.includes("*") ? new RegExp(`^${pattern.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(tool) : pattern === tool;

/** Whether the role lets a tool run: in its allow-list and not excluded (no list: every tool). */
export function allows(role: Pick<Role, "tools">, tool: string): boolean {
	if (!role.tools) return true;
	const excluded = role.tools.filter((p) => p.startsWith("!")).map((p) => p.slice(1));
	const allowed = role.tools.filter((p) => !p.startsWith("!"));
	if (excluded.some((p) => matches(p, tool))) return false;
	return allowed.length === 0 ? excluded.length > 0 : allowed.some((p) => matches(p, tool));
}

// --- bash: which commands a role runs. A command is read the way the shell would read it, and
// anything the shell would do besides running one program with literal arguments is refused,
// whatever the patterns say: redirections, ; & && ||, `…`, $(…), here-docs, an unquoted $,
// glob or brace (they'd turn into other words than the ones checked). A pipe is fine when every
// stage is allowed. What can't be read for sure is refused (fails closed).

const META: Record<string, string> = {
	">": "a redirection (>)", "<": "a redirection or here-doc (<)", ";": "a command separator (;)", "&": "& (background, &&, or a redirection)",
	"(": "a subshell or substitution (()", ")": "a subshell or substitution ())", "`": "a command substitution (`…`)", "$": "an unquoted $ (expansion or substitution)",
	"*": "an unquoted glob (*)", "?": "an unquoted glob (?)", "[": "an unquoted glob ([)", "]": "an unquoted glob (])", "{": "a brace expansion ({)", "}": "a brace expansion (})",
	"!": "an unquoted !", "^": "an unquoted ^", "\n": "a second line (a command separator)", "\r": "a carriage return",
};

/** A command's pipeline stages as the words the shell would pass, or why it can't be run as is. */
export function commandWords(command: string): { stages: string[][] } | { error: string } {
	const stages: string[][] = [[]];
	let word: string | null = null;
	const end = () => {
		if (word !== null) stages[stages.length - 1].push(word);
		word = null;
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (c === " " || c === "\t") {
			end();
		} else if (c === "\\") {
			if (i + 1 >= command.length) return { error: "a trailing backslash" };
			const n = command[++i];
			// A line continuation disappears, joining what's around it (`--out\⏎put` is --output);
			// any other escaped character is itself.
			if (n !== "\n") word = (word ?? "") + n;
		} else if (c === "'") {
			const close = command.indexOf("'", i + 1);
			if (close < 0) return { error: "an unclosed quote (')" };
			word = (word ?? "") + command.slice(i + 1, close);
			i = close;
		} else if (c === '"') {
			// In double quotes the shell still expands: only a plain $NAME or ${NAME} passes, kept as
			// written (a variable is one word there, and patterns match its name).
			let text = "";
			let j = i + 1;
			for (; j < command.length && command[j] !== '"'; j++) {
				const d = command[j];
				if (d === "`") return { error: "a command substitution (`…`) in double quotes: single-quote the text" };
				if (d === "$") {
					const v = /^\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})/.exec(command.slice(j));
					if (!v) return { error: "a $ in double quotes other than $NAME: single-quote the text" };
					text += v[0];
					j += v[0].length - 1;
				} else if (d === "\\" && j + 1 < command.length && "$`\"\\\n".includes(command[j + 1])) {
					if (command[j + 1] !== "\n") text += command[j + 1];
					j++;
				} else text += d;
			}
			if (j >= command.length) return { error: 'an unclosed quote (")' };
			word = (word ?? "") + text;
			i = j;
		} else if (c === "|") {
			if (command[i + 1] === "|") return { error: "a command separator (||)" };
			if (command[i + 1] === "&") return { error: "a redirection (|&)" };
			end();
			if (stages[stages.length - 1].length === 0) return { error: "a pipe without a command before it" };
			stages.push([]);
		} else if (c === "#" && word === null) {
			return { error: "a comment (#)" };
		} else if (META[c]) {
			return { error: META[c] };
		} else {
			word = (word ?? "") + c;
		}
	}
	end();
	if (stages.some((s) => s.length === 0)) return { error: stages.length > 1 ? "a pipe without a command after it" : "no command" };
	return { stages };
}

/**
 * A pattern's words, each alternative of its optional groups spelled out. Words are separated by
 * spaces; `*` is any one word, `**` any number of words (none too), a `*` inside a word any
 * characters of that word, and `[…]` words that may be left out: `git [-C *] log **`.
 */
export function commandPattern(pattern: string): string[][] {
	const words = pattern.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) throw new Error("an empty pattern");
	let variants: string[][] = [[]];
	for (let i = 0; i < words.length; i++) {
		if (!words[i].startsWith("[")) {
			if (words[i].endsWith("]")) throw new Error(`a ] without its [ in "${pattern}"`);
			variants = variants.map((v) => [...v, words[i]]);
			continue;
		}
		const group: string[] = [];
		let j = i;
		for (; j < words.length; j++) {
			const w = words[j].replace(j === i ? /^\[/ : /^$/, "");
			const last = w.endsWith("]");
			const inner = last ? w.slice(0, -1) : w;
			if (inner.includes("[") || inner.includes("]")) throw new Error(`nested brackets in "${pattern}"`);
			if (inner) group.push(inner);
			if (last) break;
		}
		if (j >= words.length) throw new Error(`a [ without its ] in "${pattern}"`);
		variants = variants.flatMap((v) => [v, [...v, ...group]]);
		i = j;
	}
	return variants;
}

// A word with a variable in it ($HC_X in double quotes) is known only once the shell expands it:
// to allow, it matches a whole-word * and nothing more precise; to exclude, it matches anything
// ("--output=$HOME/f" could be any word).
const wordMatches = (p: string, w: string, excluding = false) =>
	p === "*" ||
	(w.includes("$") ? excluding : (p.includes("*") ? new RegExp(`^${p.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(w) : p === w));

function wordsMatch(p: string[], w: string[], excluding: boolean, i = 0, j = 0): boolean {
	if (i === p.length) return j === w.length;
	if (p[i] === "**") {
		for (let k = j; k <= w.length; k++) if (wordsMatch(p, w, excluding, i + 1, k)) return true;
		return false;
	}
	return j < w.length && wordMatches(p[i], w[j], excluding) && wordsMatch(p, w, excluding, i + 1, j + 1);
}

/** Whether a pattern (see commandPattern) matches a command's words; excluding: for a !pattern. */
export const commandMatches = (pattern: string, words: string[], excluding = false) =>
	commandPattern(pattern).some((p) => wordsMatch(p, words, excluding));

/**
 * Why the role doesn't let bash run this command, or undefined when it does. The bash list works
 * as tools does: patterns allow, "!pattern" excludes, only exclusions allow all but those; no
 * list, any command. Every pipeline stage must be allowed.
 */
export function bashRefusal(role: Pick<Role, "bash">, command: unknown): string | undefined {
	if (!role.bash) return undefined;
	if (typeof command !== "string") return "the command isn't text";
	const read = commandWords(command);
	if ("error" in read) return `it has ${read.error}`;
	const excluded = role.bash.filter((p) => p.startsWith("!")).map((p) => p.slice(1));
	const allowed = role.bash.filter((p) => !p.startsWith("!"));
	for (const words of read.stages) {
		const shown = words.join(" ");
		if (excluded.some((p) => commandMatches(p, words, true))) return `${shown} is excluded`;
		if (allowed.length === 0 ? excluded.length === 0 : !allowed.some((p) => commandMatches(p, words))) return `${shown} isn't in the list`;
	}
	return undefined;
}
