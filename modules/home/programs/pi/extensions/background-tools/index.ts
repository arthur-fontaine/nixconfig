// bash's `background: true`: the command runs in an hc terminal, a child of the one Pi runs
// in, so Herdr shows it under the thread as it shows workers (state, output, stop), and hc's
// exit note wakes the model. Outside hc, or without the TUI to take that note, it runs in
// the foreground, and the result says so.
import { execFile } from "node:child_process";
import { Type } from "@earendil-works/pi-ai";
import { createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hcArgs, parseStarted, startedText, terminalName } from "./launch.ts";

function hc(args: string[], signal: AbortSignal | undefined): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile("hc", args, { signal, timeout: 30_000 }, (error, stdout, stderr) => {
			if (error) reject(new Error(`hc ${args[0]} failed: ${String(stderr || error.message).trim()}`));
			else resolve(stdout);
		});
	});
}

export default function (pi: ExtensionAPI) {
	// The built-in bash, rebuilt like Pi builds it, because settings can't be read while
	// extensions load.
	const template = createBashToolDefinition(process.cwd());
	const builtins = new Map<string, typeof template>();
	function builtinBash(cwd: string) {
		const settings = pi.getSettings();
		const key = JSON.stringify([cwd, settings.shellCommandPrefix, settings.shellPath]);
		let bash = builtins.get(key);
		if (!bash) {
			bash = createBashToolDefinition(cwd, { commandPrefix: settings.shellCommandPrefix, shellPath: settings.shellPath });
			builtins.set(key, bash);
		}
		return bash;
	}

	pi.registerTool({
		...template,
		parameters: Type.Object({
			...template.parameters.properties,
			background: Type.Optional(
				Type.Boolean({
					description:
						"Run it in an hc terminal, a child of this session in Herdr: the call returns at once with its address, and hc's note wakes you when it exits. timeout doesn't apply.",
				}),
			),
		}),
		promptGuidelines: [
			...(template.promptGuidelines ?? []),
			"Use bash with background: true for commands that keep running or take minutes (servers, watchers, long builds): it runs as an hc terminal under this session; read it with hc read, stop it with hc kill.",
		],
		async execute(toolCallId, { background, ...input }, signal, onUpdate, toolCtx) {
			if (!background) return builtinBash(toolCtx.cwd).execute(toolCallId, input, signal, onUpdate, toolCtx);
			if (!process.env.HC_TERMINAL_ID || toolCtx.mode !== "tui") {
				// Nothing would show it or wake the model: a server started here would never return.
				throw new Error("background: true needs Pi in an hc terminal, in the TUI. Run the command in the foreground, with a timeout if it might not end.");
			}
			const t0 = Date.now();
			const settings = pi.getSettings();
			const args = hcArgs({
				command: input.command,
				cwd: toolCtx.cwd,
				name: terminalName(input.command, toolCallId),
				shell: process.env.SHELL,
				runShell: settings.shellPath,
				commandPrefix: settings.shellCommandPrefix,
			});
			const stdout = await hc(args, signal);
			const started = parseStarted(stdout);
			if (!started) throw new Error(`hc run gave no terminal: ${stdout.trim().slice(0, 300)}`);
			const text = startedText(started);
			// Scripts get bash's declared shape; exit_code is the launch's, the command's comes in hc's note.
			const structuredContent = { output: text, truncated: false, exit_code: 0, wall_time_seconds: (Date.now() - t0) / 1000 };
			return { content: [{ type: "text", text }], details: undefined, structuredContent } as unknown as Awaited<ReturnType<typeof template.execute>>;
		},
	});
}
