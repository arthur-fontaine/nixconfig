import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { allows, bashRefusal, commandMatches, commandPattern, commandWords, findRole, frontmatter, parseRole, tokens } from "../role.ts";

test("tokens read 100k, 1.5M and plain numbers", () => {
	assert.equal(tokens("100k"), 100_000);
	assert.equal(tokens("1.5M"), 1_500_000);
	assert.equal(tokens("40000"), 40_000);
	assert.equal(tokens(400_000), 400_000);
	for (const bad of ["", "big", "-1k", "0", undefined]) assert.equal(tokens(bad), undefined);
});

test("a definition's frontmatter sets the role and its body is the instruction", () => {
	const role = parseRole(
		"---\nmodel: claude-sonnet-5\neffort: medium\ntools:\n  - codemode\n  - mcp__*\nadvisor: off\ncompactAt: 400k\n---\nReport to your thread.\n",
		"/r/worker.md",
	);
	const { fields, ...rest } = role;
	assert.equal(fields?.compactAt, "400k");
	assert.deepEqual(rest, { name: "worker", file: "/r/worker.md", model: "claude-sonnet-5", effort: "medium", tools: ["codemode", "mcp__*"], advisor: "off", compactAt: 400_000, bash: undefined, prompt: "Report to your thread." });
	assert.deepEqual(parseRole("Only a body", "/r/plain.md").tools, undefined);
	assert.deepEqual(frontmatter("---\ntools: [read, 'bash']\n---\nx").fields.tools, ["read", "bash"]);
	assert.throws(() => parseRole("---\ncompactAt: lots\n---\n", "/r/x.md"), /compactAt/);
	assert.throws(() => frontmatter("---\nnot a field\n---\n"), /unreadable/);
});

test("the allow-list takes exact names and globs; no list allows everything", () => {
	const role = { tools: ["codemode", "read", "mcp__*"] };
	assert.ok(allows(role, "codemode"));
	assert.ok(allows(role, "mcp__blender__render"));
	assert.ok(!allows(role, "edit"));
	assert.ok(!allows(role, "readx"));
	assert.ok(allows({}, "edit"));
	assert.ok(!allows({ tools: [] }, "read"));
	const orchestrator = { tools: ["!edit", "!write"] };
	assert.ok(allows(orchestrator, "bash") && allows(orchestrator, "codemode"));
	assert.ok(!allows(orchestrator, "edit") && !allows(orchestrator, "write"));
	assert.ok(!allows({ tools: ["mcp__*", "!mcp__blender*"] }, "mcp__blender_render"));
});

test("a role is found by file name, then by its name field, in the first folder that has it", () => {
	const a = fs.mkdtempSync(path.join(os.tmpdir(), "roles-a-"));
	const b = fs.mkdtempSync(path.join(os.tmpdir(), "roles-b-"));
	fs.writeFileSync(path.join(a, "worker.md"), "---\neffort: low\n---\nA");
	fs.writeFileSync(path.join(b, "worker.md"), "---\neffort: high\n---\nB");
	fs.writeFileSync(path.join(b, "orch.md"), "---\nname: orchestrator\n---\nO");
	assert.equal(findRole("worker", [path.join(a, "none"), a, b])?.effort, "low");
	assert.equal(findRole("orchestrator", [a, b])?.prompt, "O");
	assert.equal(findRole("judge", [a, b]), undefined);
	for (const dir of [a, b]) fs.rmSync(dir, { recursive: true, force: true });
});

test("a command is read as the shell's words; anything but one program with literal arguments is refused", () => {
	assert.deepEqual(commandWords("git -C '/a b' log --format='%h %s' -5"), { stages: [["git", "-C", "/a b", "log", "--format=%h %s", "-5"]] });
	assert.deepEqual(commandWords('send t1 "Report to $PARENT_ID or ${PARENT_ID}, \\"done\\""'), { stages: [["send", "t1", 'Report to $PARENT_ID or ${PARENT_ID}, "done"']] });
	assert.deepEqual(commandWords("status --json | grep -c x"), { stages: [["status", "--json"], ["grep", "-c", "x"]] });
	assert.deepEqual(commandWords("a \\\n b ''"), { stages: [["a", "b", ""]] });
	// As bash: a line continuation joins the word around it.
	assert.deepEqual(commandWords("git log --out\\\nput=f"), { stages: [["git", "log", "--output=f"]] });
	for (const bad of ["echo x > f", "echo x >> f", "cat < f", "cat <<EOF", "a; b", "a && b", "a || b", "a &", "echo `id`", "echo $(id)",
		'echo "$(id)"', 'echo "`id`"', 'echo "${X:-y}"', "echo $HOME", "ls *.ts", "ls a?", "ls [ab]", "echo {a,b}", "(a)", "a |& b", "a |", "| a",
		"a\nb", "a # c", "'open", '"open', "a\\", ""]) {
		assert.ok("error" in commandWords(bad), bad);
	}
});

test("a pattern's words: * one word, ** any number, * inside a word, [optional] groups", () => {
	assert.deepEqual(commandPattern("git [-C *] status"), [["git", "status"], ["git", "-C", "*", "status"]]);
	assert.equal(commandPattern("f [-q] [origin]").length, 4);
	for (const bad of ["", "a [b", "a b]", "a [[b]]"]) assert.throws(() => commandPattern(bad), bad);
	const words = (c: string) => (commandWords(c) as { stages: string[][] }).stages[0];
	assert.ok(commandMatches("git [-C *] log **", words("git -C /x log --oneline -5")));
	assert.ok(commandMatches("git [-C *] log **", words("git log")));
	assert.ok(!commandMatches("git [-C *] log **", words("git -C /x commit -m log")));
	assert.ok(commandMatches("run --name * worker *", words("run --name w worker 'the task'")));
	assert.ok(!commandMatches("run --name * worker *", words("run --name w worker task more")));
	assert.ok(commandMatches("git ** --output* **", words("git log --output=f")));
	// A variable is known only once expanded: it matches * and **, nothing more precise.
	assert.ok(commandMatches("run --cwd * worker *", words('run --cwd "$PWD" worker x')));
	assert.ok(!commandMatches("git status", words('git "$SUB"')));
	assert.ok(!commandMatches("git --o*", words('git "--o$X"')));
	// ...and to exclude, it matches anything: it could expand to the excluded word.
	assert.ok(commandMatches("git ** --output* **", words('git log "$X"'), true));
});

test("bash: patterns allow, !patterns exclude, every pipe stage is checked; no list, any command", () => {
	const role = parseRole("---\nbash:\n  - git [-C *] status **\n  - git [-C *] log **\n  - grep **\n  - \"!git ** --output* **\"\n---\n", "/r/o.md");
	assert.deepEqual(role.bash, ["git [-C *] status **", "git [-C *] log **", "grep **", "!git ** --output* **"]);
	assert.equal(bashRefusal(role, "git status -sb"), undefined);
	assert.equal(bashRefusal(role, "git -C /w log --oneline | grep fix"), undefined);
	assert.match(bashRefusal(role, "git log --output=f") ?? "", /excluded/);
	assert.match(bashRefusal(role, 'git log "--output=$HOME/f"') ?? "", /excluded/);
	assert.match(bashRefusal(role, "git log --out\\\nput=f") ?? "", /excluded/);
	assert.equal(bashRefusal(role, 'git log "$X"'.replace("$X", "--oneline")), undefined);
	assert.match(bashRefusal(role, "git commit -m x") ?? "", /isn't in the list/);
	assert.match(bashRefusal(role, "git log | sed -i s/a/b/ f") ?? "", /sed -i s\/a\/b\/ f isn't in the list/);
	assert.match(bashRefusal(role, "git status > f") ?? "", /redirection/);
	assert.match(bashRefusal(role, 42) ?? "", /isn't text/);
	assert.equal(bashRefusal({}, "echo x > f"), undefined);
	assert.ok(bashRefusal({ bash: [] }, "git status"));
	assert.equal(bashRefusal({ bash: ["!rm **"] }, "ls -la"), undefined);
	assert.ok(bashRefusal({ bash: ["!rm **"] }, "rm -rf x"));
	assert.ok(bashRefusal({ bash: ["!rm **"] }, "ls > x"));
	assert.equal(parseRole("---\nbash: git status\n---\n", "/r/o.md").bash?.[0], "git status");
	assert.throws(() => parseRole("---\nbash:\n  - git [-C status\n---\n", "/r/o.md"), /bash/);
});
