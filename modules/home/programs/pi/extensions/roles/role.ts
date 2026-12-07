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
	return {
		name: str("name") ?? path.basename(file, ".md"),
		file,
		model: str("model"),
		effort: str("effort"),
		tools,
		advisor: str("advisor"),
		compactAt,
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
