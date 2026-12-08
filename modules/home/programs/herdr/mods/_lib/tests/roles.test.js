// The orchestrators Herdr starts, a worktree's (_lib/worktree.js, for nix-menu and nix-new) and
// a project's (kanban/src/herdr.ts): both pass Pi a --role, and that role is defined in
// herdr/roles/, the folder the herdr module gives Pi's roles extension.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { wtArgv } from "../worktree.js";
import { orchestratorArgv } from "../../../kanban/src/herdr.ts";

const roles = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../roles");
const roleOf = (argv) => argv[argv.indexOf("--role") + 1];

test("both orchestrators start Pi the same way: a name, then a role, and no prompt file", () => {
  for (const argv of [wtArgv("wt-a", "/h"), orchestratorArgv("app", "/h")]) {
    assert.deepEqual([argv[0], argv[1], argv[3]], ["pi", "--name", "--role"]);
    assert.equal(argv.length, 5);
    assert.ok(!argv.includes("--append-system-prompt"));
  }
});

test("each role an orchestrator starts in is defined in herdr/roles", () => {
  for (const argv of [wtArgv("wt-a", "/h"), orchestratorArgv("app", "/h")]) {
    const file = path.join(roles, `${roleOf(argv)}.md`);
    assert.ok(fs.existsSync(file), file);
    const text = fs.readFileSync(file, "utf8");
    assert.match(text, /^---\n[\s\S]*?\nadvisor: off\n[\s\S]*?\n---\n/);
    // An allow-list (U7), without edit nor write.
    const tools = /\ntools: \[([^\]\n]*)\]\n/.exec(text)?.[1].split(",").map((t) => t.trim().replace(/^"|"$/g, ""));
    assert.ok(tools?.length && tools.every((t) => t && !t.startsWith("!")), `${file}: tools isn't an allow-list`);
    // A glob only as exactly mcp__<server>__* for a server Arthur gives orchestrators (A25:
    // Chrome, context7, Linear by each of its names), and none that could match edit or write.
    const servers = ["claude-in-chrome", "context7", "linear", "linear-server", "linear_server"];
    const glob = (t) => new RegExp("^" + t.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
    assert.ok(tools.filter((t) => t.includes("*")).every((t) => servers.some((s) => t === `mcp__${s}__*`)), `${file}: a glob other than mcp__<server>__* for A25's servers`);
    assert.ok(!tools.some((t) => glob(t).test("edit") || glob(t).test("write")), `${file}: tools allows editing`);
  }
});
