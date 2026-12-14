import assert from "node:assert/strict";
import { test } from "node:test";
import { hcArgs, MARK, parseStarted, SCRIPT, startedText, terminalName } from "../launch.ts";

test("a terminal name hc accepts, told apart by the call id", () => {
	const name = terminalName("pnpm run test -- --watch src/Some File.ts", "toolu_01F3uru2uPAuHEfEbZvJfffN");
	assert.match(name, /^[a-z0-9_-]{1,32}$/);
	assert.equal(name, "pnpm-run-test-watch-sr-jfffn");
	assert.equal(terminalName("!!!", "x"), "bg-x");
});

test("hc starts the command as a child, through the login shell and direnv", () => {
	const args = hcArgs({ command: "pnpm dev", cwd: "/w", name: "pnpm-dev-ab", shell: "/bin/zsh" });
	assert.deepEqual(args.slice(0, 8), ["run", "--bg", "--json", "--name", "pnpm-dev-ab", "--cwd", "/w", "--"]);
	assert.ok(!args.includes("--no-parent") && !args.includes("--no-notify"), "the exit note must reach Pi");
	assert.deepEqual(args.slice(8), ["/usr/bin/env", MARK, "/bin/zsh", "-lic", SCRIPT, "pi-background", "pnpm dev", "/bin/bash"]);
	assert.equal(hcArgs({ command: "ls", cwd: "/", name: "n", runShell: "/opt/sh" }).at(-1), "/opt/sh");
	assert.equal(hcArgs({ command: "ls", cwd: "/", name: "n", commandPrefix: "set -e" }).at(-2), "set -e\nls");
});

test("hc's answer gives the terminal's address", () => {
	assert.deepEqual(parseStarted('{"address":"t1sw","name":"k56","parent":"t1sv","state":"live"}\n'), { address: "t1sw", name: "k56", parent: "t1sv" });
	assert.equal(parseStarted("oops"), undefined);
	const text = startedText({ address: "t1sw", name: "k56" });
	assert.match(text, /hc read t1sw/);
	assert.match(text, /hc kill t1sw/);
});
