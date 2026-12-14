// A bash call with `background: true` becomes an hc terminal, a child of Pi's own: Herdr shows
// it under the thread like a worker, and hc types a note into Pi when it exits, which wakes
// the model (hc-inbox). No Pi imports, so tests run without node_modules.

// Set in the command's environment; my-threads tells a background command from a worker by it.
export const MARK = "PI_SHELL_ENV=background";

// hc's core starts a terminal with the login session's environment, not Pi's: no mise, no
// direnv. As shell-env does for Pi, the person's interactive login shell rebuilds it, then
// direnv's export for the folder; then the command (`$1`) runs in the shell Pi's own bash
// runs it in (`$2`), so it means the same as in the foreground (no zsh aliases).
export const SCRIPT = [
	'command -v direnv >/dev/null 2>&1 && eval "$(direnv export zsh 2>/dev/null)" 2>/dev/null',
	'exec "$2" -c "$1"',
].join("; ");

/** A name hc accepts (1-32 of a-z 0-9 - _), from the command's first words and the call id. */
export function terminalName(command: string, toolCallId: string): string {
	const words = command
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 22)
		.replace(/-+$/, "");
	const tag = toolCallId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(-5) || "bg";
	return `${words || "bg"}-${tag}`;
}

export interface LaunchOptions {
	command: string;
	cwd: string;
	name: string;
	/** The person's login shell, which rebuilds the environment. */
	shell?: string;
	/** The shell that runs the command: Pi's shellPath setting, else /bin/bash, as the built-in bash. */
	runShell?: string;
	commandPrefix?: string;
}

/** hc's arguments to start the command as a child of the terminal hc runs from. */
export function hcArgs({ command, cwd, name, shell, runShell, commandPrefix }: LaunchOptions): string[] {
	const full = commandPrefix ? `${commandPrefix}\n${command}` : command;
	return ["run", "--bg", "--json", "--name", name, "--cwd", cwd, "--", "/usr/bin/env", MARK, shell || "/bin/zsh", "-lic", SCRIPT, "pi-background", full, runShell || "/bin/bash"];
}

export interface Started {
	address: string;
	name: string;
	parent?: string | null;
}

/** hc run --json's answer, or undefined when it isn't one. */
export function parseStarted(stdout: string): Started | undefined {
	try {
		const out = JSON.parse(stdout.trim().split("\n").pop() ?? "");
		if (typeof out?.address !== "string") return undefined;
		return { address: out.address, name: typeof out.name === "string" ? out.name : out.address, parent: out.parent ?? null };
	} catch {
		return undefined;
	}
}

export function startedText(started: Started): string {
	return [
		`Started in the background as hc terminal ${started.address} (${started.name}), a child of this session in Herdr.`,
		"When it exits, hc sends you a note with its exit code and last lines, which wakes you: keep working, don't poll or sleep.",
		`Until then: \`hc read ${started.address} --lines 50\` shows its output, \`hc wait ${started.address} --output <text>\` waits for a line (a server ready), \`hc kill ${started.address}\` stops it.`,
		`Once you have what you need from it after it exits: \`hc rm ${started.address}\`.`,
	].join(" ");
}
