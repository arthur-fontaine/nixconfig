// Syntax highlighting for Pi's bash tool: the command in its language (and the
// Python, SQL, JavaScript… it embeds), and its output's telling parts. Codemode rows
// get the same: a title, the script once opened, and the calls it made (codemode.ts). It
// recolors whatever the bash renderers before it drew, so other extensions'
// additions to the row stay as they are, and every color is a theme token.
import { type ExtensionAPI, getLanguageFromPath, highlightCode, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { escapes, FG_RESET, railOf, stripAnsi } from "../_shared/ansi.ts";
import { callLines, forInner, NestedCalls, scriptLines, scriptTitle, underRail } from "./codemode.ts";
import { displayedCommand, fold, normalizeCommand, type Preview, readPreview } from "./command.ts";
import { highlightShell, type Paint } from "./highlight.ts";
import { type Document, overlay } from "./overlay.ts";
import { styleOutput } from "./output.ts";
import { Rows } from "./rows.ts";

type RenderCall = NonNullable<ToolRenderers["renderCall"]>;
type RenderResult = NonNullable<ToolRenderers["renderResult"]>;
type RenderContext = Parameters<RenderCall>[2];
type ToolResult = Parameters<RenderResult>[0];

const SHORTCUT = "ctrl+shift+o";
// compact-tools' Claude-style call line, and the column its rows' text starts at.
const CLAUDE_TITLE = /^ *\S+ Bash\(/;
const CLAUDE_CODEMODE_TITLE = /^ *\S+ Codemode\(/;
const CLAUDE_BODY = "      ";
// Rows the shortcut redraws; older ones redraw on their next render.
const MAX_ROWS = 200;

// Extensions Pi doesn't map, as getLanguageFromPath leaves them out.
const EXTRA_LANGUAGES: Record<string, string> = { nix: "nix", mts: "typescript", cts: "typescript", jsonc: "json", json5: "json" };

function languageForPath(file: string): string | undefined {
	return getLanguageFromPath(file) ?? EXTRA_LANGUAGES[file.split(".").pop()?.toLowerCase() ?? ""];
}

// Languages highlight.js knows; Pi loads most of them after startup.
const known = new Set<string>();

function knows(language: string): boolean {
	if (known.has(language)) return true;
	// An unknown language gets highlightCode's fallback, the same as no language.
	const probe = highlightCode("x", language)[0];
	if (probe === highlightCode("x", "")[0]) return false;
	known.add(language);
	return true;
}

function paintFor(theme: Theme): Paint {
	return {
		fg: (token, text) => theme.fg(token, text),
		open: (token) => theme.getFgAnsi(token),
		bold: (text) => theme.bold(text),
		// highlightCode uses the active theme, the one `theme` stands for.
		code: (code, language) => (knows(language) ? highlightCode(code, language) : undefined),
		languageForPath,
	};
}

// Changes when the theme does, light to dark included.
const themeKey = (theme: Theme) => `${theme.name}\0${theme.getFgAnsi("syntaxString")}\0${theme.getFgAnsi("toolOutput")}`;

/** Another renderer's component, its lines recolored. Pi hands it back as `lastComponent`. */
class Recolored implements Component {
	readonly inner: Component;
	private readonly theme: Theme;
	private readonly recolor: (lines: string[], width: number) => string[];
	private cache?: { width: number; key: string; input: string[]; output: string[] };

	constructor(inner: Component, theme: Theme, recolor: (lines: string[], width: number) => string[]) {
		this.inner = inner;
		this.theme = theme;
		this.recolor = recolor;
	}

	render(width: number): string[] {
		const input = this.inner.render(width);
		const key = themeKey(this.theme);
		const cache = this.cache;
		if (cache && cache.width === width && cache.key === key && sameLines(cache.input, input)) return cache.output;
		let output: string[];
		try {
			output = this.recolor(input, width);
		} catch {
			output = input;
		}
		this.cache = { width, key, input: [...input], output };
		return output;
	}

	invalidate(): void {
		this.cache = undefined;
		this.inner.invalidate();
	}

	handleMouse(event: Parameters<NonNullable<Component["handleMouse"]>>[0]) {
		return this.inner.handleMouse?.(event);
	}

	handleInput(data: string): void {
		this.inner.handleInput?.(data);
	}
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((line, i) => line === b[i]);
}

// The inner renderer reuses its own previous component (Pi's bash renderer
// calls setText on it), never this wrapper.
function innerContext(context: RenderContext): RenderContext {
	const last = context.lastComponent;
	return { ...context, lastComponent: last instanceof Recolored ? last.inner : undefined };
}

// One-entry memo per row: renders repeat with the same input on every frame.
function memo<T>(compute: (key: string) => T): (key: string) => T {
	let last: { key: string; value: T } | undefined;
	return (key) => {
		if (last?.key !== key) last = { key, value: compute(key) };
		return last.value;
	};
}

// What Pi's bash renderer prints of a result, the same way: colors, carriage
// returns and other control characters removed, tabs expanded by its Text.
function outputText(result: ToolResult): string {
	return result.content
		.filter((block) => block.type === "text")
		.map((block) => stripAnsi(block.text ?? ""))
		.join("\n")
		.replace(/\r/g, "")
		.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
		.trim()
		.replace(/\t/g, "   ");
}

interface Settings {
	commandPreview: Preview;
	expandWhileWriting: boolean;
}

export default function (pi: ExtensionAPI) {
	// Settings can't be read while extensions load.
	let settings: Settings = { commandPreview: 2, expandWhileWriting: true };
	let showWholeCommands = false;
	const rows = new Rows(MAX_ROWS);
	const remember = (context: RenderContext) => rows.remember(context.toolCallId, context.invalidate);

	// bash-titles' names for long commands: a collapsed row reads as the name, an opened one
	// shows the command. Rows are drawn again when a name arrives.
	// Made here or there, whichever extension loads first (this one does, bash-titles fills it).
	const holder = globalThis as unknown as Record<symbol, { get(command: string): string | undefined; listeners: Set<() => void> } | undefined>;
	const titles = (holder[Symbol.for("pi-extension-bash-titles")] ??= { get: () => undefined, script: () => undefined, listeners: new Set() }) as {
		get(command: string): string | undefined;
		script?(code: string): string | undefined;
		// The session's title for a call (a resumed row whose title another Pi's cache has).
		call?(toolCallId: string): string | undefined;
		listeners: Set<() => void>;
	};
	const nested = new NestedCalls();
	titles.listeners.add(() => rows.redrawAll());

	const renderCall =
		(inner: RenderCall): RenderCall =>
		(args, theme, context) => {
			remember(context);
			const raw = (args as { command?: unknown } | undefined)?.command;
			if (typeof raw !== "string") return new Recolored(inner(args, theme, innerContext(context)), theme, (lines) => lines);
			const writing = settings.expandWhileWriting && !context.argsComplete && !context.executionStarted && context.isPartial;
			const title = !writing && !showWholeCommands ? (titles.get(raw) ?? titles.call?.(context.toolCallId)) : undefined;
			const lines = displayedCommand(normalizeCommand(raw), context.cwd).split("\n");
			if (title) {
				const component = inner({ ...(args as object), command: title }, theme, innerContext(context));
				if (!context.expanded) return new Recolored(component, theme, (drawn) => drawn);
				// Opened: the title stays, the whole command goes under it, in the rows' body column.
				const styled = memo(() => highlightShell(paintFor(theme), lines.join("\n")));
				return new Recolored(component, theme, (drawn, width) => {
					const indent = CLAUDE_TITLE.test(stripAnsi(drawn[0] ?? "")) ? CLAUDE_BODY : "";
					const room = Math.max(10, width - indent.length - 2);
					const body = styled(themeKey(theme)).flatMap((line, i) =>
						wrapTextWithAnsi(line, room).map((part, j) => `${indent}${i === 0 && j === 0 ? theme.fg("bashMode", theme.bold("$")) : " "} ${part}`),
					);
					return [drawn[0] ?? "", ...body.map((line) => truncateToWidth(line, width)), ...drawn.slice(1)];
				});
			}
			const limit: Preview = writing || showWholeCommands ? "all" : context.expanded ? settings.commandPreview : 1;
			const { shown, hidden } = fold(lines, limit);
			const component = inner({ ...(args as object), command: shown.join("\n") }, theme, innerContext(context));
			const doc = memo((): Document => {
				const styled = highlightShell(paintFor(theme), lines.join("\n"));
				return { plain: shown, styled: styled.slice(0, shown.length) };
			});
			return new Recolored(component, theme, (drawn, width) => {
				const lead = { text: "$ ", styled: theme.fg("bashMode", theme.bold("$")) + " " };
				let out = overlay(drawn, doc(themeKey(theme)), { match: "run", lead });
				// Collapsed, an untitled command keeps to the title's one row, cut rather than wrapped.
				const collapsed = limit === 1;
				if (collapsed && out.length > 1 && CLAUDE_TITLE.test(stripAnsi(out[0] ?? ""))) {
					out = [truncateToWidth(out[0]!, Math.max(1, width - 2), "") + FG_RESET + theme.fg("toolOutput", "…)")];
				}
				if (hidden > 0 && !collapsed) {
					const hint = `… ${hidden} more command line${hidden === 1 ? "" : "s"} · ${SHORTCUT} shows all`;
					// Under compact-tools' `⦁ Bash(…)` title, in its rows' body column.
					const indent = CLAUDE_TITLE.test(stripAnsi(drawn[0] ?? "")) ? CLAUDE_BODY : "";
					out.push(truncateToWidth(indent + theme.fg("dim", hint), width));
				}
				return out;
			});
		};

	const renderResult =
		(inner: RenderResult): RenderResult =>
		(result, options, theme, context) => {
			const component = inner(result, options, theme, innerContext(context));
			const text = outputText(result);
			const doc = memo((): Document => {
				const plain = text.split("\n");
				return { plain, styled: styleOutput(paintFor(theme), plain) };
			});
			// Only lines drawn in the plain output color are output; hints,
			// warnings and other extensions' lines have their own colors.
			const plainOutput = (line: string) => {
				// A faint toolOutput opens with SGR 2 too and closes with 22.
				const own = new Set([...escapes(theme.fg("toolOutput", "x")), FG_RESET]);
				const codes = escapes(line);
				return codes.includes(theme.getFgAnsi("toolOutput")) && codes.every((code) => own.has(code));
			};
			return new Recolored(component, theme, (drawn) =>
				text ? overlay(drawn, doc(themeKey(theme)), { match: "line", accept: plainOutput, rail: railOf(drawn) }) : drawn,
			);
		};

	// A script's row as a bash row: its title (bash-titles), and the script once opened.
	const codemodeCall =
		(inner: RenderCall): RenderCall =>
		(args, theme, context) => {
			remember(context);
			const code = (args as { code?: unknown } | undefined)?.code;
			if (typeof code !== "string") return new Recolored(inner(args, theme, innerContext(context)), theme, (lines) => lines);
			const title = titles.script?.(code) ?? titles.call?.(context.toolCallId) ?? scriptTitle(code, nested.of(context.toolCallId), (command) => titles.get(command), context.cwd, Boolean(context.argsComplete || context.executionStarted || !context.isPartial));
			const component = inner(title ? { ...(args as object), code: title } : args, theme, innerContext(context));
			if (!context.expanded || !code.trim()) return new Recolored(component, theme, (drawn) => drawn);
			const styled = memo(() => scriptLines(paintFor(theme), code));
			return new Recolored(component, theme, (drawn, width) => {
				const indent = CLAUDE_CODEMODE_TITLE.test(stripAnsi(drawn[0] ?? "")) ? CLAUDE_BODY : "";
				const room = Math.max(10, width - indent.length);
				const body = styled(themeKey(theme)).flatMap((line) => wrapTextWithAnsi(line, room).map((part) => indent + part));
				return [drawn[0] ?? "", ...body.map((line) => truncateToWidth(line, width)), ...drawn.slice(1)];
			});
		};

	// Its result with the calls it made on top, each as its own row's title.
	const codemodeResult =
		(inner: RenderResult): RenderResult =>
		(result, options, theme, context) => {
			remember(context);
			const own = forInner(result);
			const component = inner(own, options, theme, innerContext(context));
			const calls = nested.of(context.toolCallId);
			if (!calls.length) return new Recolored(component, theme, (drawn) => drawn);
			const output = outputText(own as ToolResult);
			return new Recolored(component, theme, (drawn, width) => {
				const lines = callLines(paintFor(theme), calls, (command) => titles.get(command), context.cwd, options.expanded, output);
				const room = Math.max(10, width - CLAUDE_BODY.length);
				return underRail(drawn, lines.map((line) => truncateToWidth(line, room)), CLAUDE_BODY).map((line) => truncateToWidth(line, width));
			});
		};

	pi.on("tool_execution_start", async (event) => {
		if (!event.parentToolCallId) return;
		nested.start(event.parentToolCallId, event.toolCallId, event.toolName, event.args);
		// The script's title can come from its calls (scriptTitle).
		rows.redraw(event.parentToolCallId.split("/", 1)[0]!);
	});

	pi.on("tool_execution_end", async (event) => {
		if (!event.parentToolCallId) return;
		const text = (event.result as { content?: { type?: string; text?: string }[] } | undefined)?.content?.find((block) => block.type === "text")?.text;
		nested.end(event.parentToolCallId, event.toolCallId, event.isError, text);
		rows.redraw(event.parentToolCallId.split("/", 1)[0]!);
	});

	// The calls' previews go in the script's result details, as bash-changes' diff does: a resumed
	// session draws the row as it was. Details aren't sent to the model.
	pi.on("tool_result", async (event) => {
		if (event.toolName !== "codemode") return;
		const outputs = nested.outputs(event.toolCallId);
		if (!Object.keys(outputs).length) return;
		const details = event.details as unknown;
		if (details !== undefined && (typeof details !== "object" || details === null || Array.isArray(details))) return;
		return { details: { ...(details as object | undefined), callOutputs: outputs } };
	});

	const restore = (entries: readonly unknown[]) => {
		for (const entry of entries) nested.restore((entry as { message?: unknown }).message);
		rows.redrawAll();
	};

	pi.registerToolRenderer((toolName, next) => {
		const renderers = next();
		if (toolName === "codemode" && renderers) {
			return {
				...renderers,
				...(renderers.renderCall && { renderCall: codemodeCall(renderers.renderCall) }),
				...(renderers.renderResult && { renderResult: codemodeResult(renderers.renderResult) }),
			};
		}
		if (toolName !== "bash" || !renderers) return renderers;
		return {
			...renderers,
			...(renderers.renderCall && { renderCall: renderCall(renderers.renderCall) }),
			...(renderers.renderResult && { renderResult: renderResult(renderers.renderResult) }),
		};
	});

	pi.on("session_start", async (_event, ctx) => {
		restore(ctx.sessionManager.getBranch());
		const own = (pi.getSettings() as { syntaxHighlighting?: Record<string, unknown> }).syntaxHighlighting ?? {};
		settings = {
			commandPreview: readPreview(own.commandPreview, 2),
			expandWhileWriting: own.expandWhileWriting !== false,
		};
	});

	pi.on("session_tree", async (_event, ctx) => {
		restore(ctx.sessionManager.getBranch());
	});

	pi.on("session_shutdown", async () => {
		nested.clear();
	});

	pi.registerShortcut(SHORTCUT, {
		description: "Show or fold multi-line bash commands",
		handler: () => {
			showWholeCommands = !showWholeCommands;
			rows.redrawAll();
		},
	});

	pi.registerCommand("syntax-highlighting-status", {
		description: "Show what the bash syntax highlighting can color",
		handler: async (_args, ctx) => {
			const languages = ["javascript", "typescript", "python", "perl", "ruby", "php", "lua", "sql", "awk", "json", "yaml", "applescript"];
			const missing = languages.filter((language) => !knows(language));
			const lines = [
				`Bash commands: colored with theme "${ctx.ui.theme.name ?? "custom"}".`,
				missing.length
					? `Embedded code: ${languages.filter((l) => !missing.includes(l)).join(", ")}; not loaded yet: ${missing.join(", ")}.`
					: `Embedded code: ${languages.join(", ")}.`,
				`Commands fold to 1 line, ${settings.commandPreview} expanded; ${SHORTCUT} shows them whole (${showWholeCommands ? "on" : "off"}).`,
			];
			ctx.ui.notify(lines.join("\n"), missing.length ? "warning" : "info");
		},
	});
}
