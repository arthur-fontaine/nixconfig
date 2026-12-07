import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { allows, findRole, frontmatter, parseRole, tokens } from "../role.ts";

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
	assert.deepEqual(rest, { name: "worker", file: "/r/worker.md", model: "claude-sonnet-5", effort: "medium", tools: ["codemode", "mcp__*"], advisor: "off", compactAt: 400_000, prompt: "Report to your thread." });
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
