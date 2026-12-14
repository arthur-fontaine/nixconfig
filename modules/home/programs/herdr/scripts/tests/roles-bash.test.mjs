// The bash lists of Herdr's roles (U7): the dispatcher looks and delegates,
// never writes. Every command their instructions teach must pass, and what writes must not. The
// roles extension reads the lists (pi/extensions/roles, bashRefusal).
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { allows, bashRefusal, findRole } from "../../../pi/extensions/roles/role.ts";

const roles = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../roles");
const role = (name) => findRole(name, [roles]);
const ALL = ["dispatcher"];

const passes = (name, command) => assert.equal(bashRefusal(role(name), command), undefined, `${name} should run: ${command}`);
const refused = (name, command) => assert.ok(bashRefusal(role(name), command), `${name} should refuse: ${command}`);

test("the dispatcher has a bash list; a thread and a worker don't", () => {
	for (const name of ALL) assert.ok(role(name).bash?.length > 10, name);
	for (const name of ["thread", "worker"]) assert.equal(role(name).bash, undefined, name);
});

// herdr-kanban is the CLI's old name, kept as an alias: both are allowed, the same way.
const both = (c) => (c.startsWith("herdr-kanban ") ? [c, c.replace("herdr-kanban", "herdr-threads")] : [c]);

test("every role that looks runs what its instruction teaches for looking", () => {
	for (const name of ALL) {
		for (const command of [
			"hc ls", "hc ls --json", "hc get t7", "hc get --json t7", "hc read --lines 60 t7", "hc --skill", "herdr-app ls",
			"herdr-kanban ls --json", "herdr-kanban proposals", "herdr-kanban projects", "herdr-kanban proposal p3 accept",
			"herdr-kanban add 'Fix the menu' --thread --todo --project nixconfig --prompt 'Arthur wants `x`; see the \"menu\"'",
			'herdr-kanban add "Fix the menu" --thread --todo --project nixconfig --prompt "Arthur wants x; see the menu"',
			// A multi-line brief: real line breaks inside the quotes (\n would stay two characters).
			"herdr-kanban add 'Fix the menu' --thread --todo --project nixconfig --prompt 'Arthur wants x.\n\nSee the menu.'",
			"herdr-kanban add 'Fix the menu' --thread --todo --project nixconfig --after k2 --ram 8 --when 'the build is green' --prompt 'x'",
			"herdr-kanban set k4 --ram 8 --exclusive ios-simulator --after k2 --when 'the build is green'",
			"git status --short --branch", "git log --oneline -5", "git -C ../other diff --stat", "git show HEAD:README.md",
			"git worktree list", "git branch -a", "git branch -r --contains abc123", "git -C /w rev-parse --abbrev-ref HEAD",
			"git ls-files", "grep -rn needle src", "git log --oneline origin/main..HEAD | head -20", "hc ls --json | jq '.[] | .name'",
		].flatMap(both)) passes(name, command);
	}
});

test("what writes, chains or runs something else is refused, in every role that looks", () => {
	for (const name of ALL) {
		for (const command of [
			"echo x > f", "echo x >> f", "sed -i '' s/a/b/ f", "sed -i s/a/b/ f", "tee f", "cp a b", "mv a b", "rm -rf x", "touch f", "mkdir d",
			"python3 -c 'open(\"f\",\"w\")'", "node -e 'x'", "perl -pi -e s/a/b/ f", "cat <<EOF", "git status; rm f", "git status && git commit -m x",
			"cd sub && git status", "git status || true", "echo $(id)", "echo `id`", "git log | tee f", "git log | sort -o f",
			"git commit -m x", "git add -A", "git push", "git merge feat", "git rebase main", "git reset --hard", "git checkout -b x", "git stash",
			"git branch new-branch", "git branch -D old", "git branch -m a b", "git tag v1", "git apply p.diff", "git am p", "git cherry-pick abc",
			"git -c core.pager=sh log", "git config user.name x", "git log --output=f", "git diff --output f", 'git log "--output=$HOME/f"', "git log --out\\\nput=f",
			"git grep -O vim needle", "git grep -nOtouch needle", "git grep needle", "herdr-kanban daemon", "herdr-threads daemon",
			"git fetch --upload-pack=sh origin", "hc exec ls", "hc file write f", "hc keys t7 enter", "hc label t7 a=b",
			"hc run --bg --name x sh -c 'echo > f' worker", "hc run --bg --name x --cwd d pi 'do it'", "hc run --bg --name x bash 'x'", "hc run worker 'x'",
			"herdr-app do layout.show", "sh -c 'git status'", "bash -c x", "env git status", "X=1 git status",
		]) refused(name, command);
	}
});

test("the dispatcher makes no worktree, neither steers nor starts anyone", () => {
	refused("dispatcher", "git worktree add -b feat/menu ../menu origin/main");
	refused("dispatcher", "git fetch -q origin");
	for (const command of ['hc send t7 "x"', 'hc run --bg --name w worker "x"', "hc kill t7", "hc rm t7", "hc wait t7"]) refused("dispatcher", command);
});

// The tools (U7): an allow-list, so an MCP tool or one an extension adds later is refused too
// (roles-tools.mjs shows it in a live session, for an MCP server's tool). The dispatcher gets
// no glob: Claude in Chrome, context7 and Linear, which the orchestrators had (A25), are refused.
test("the dispatcher uses only the tools of its allow-list", () => {
	const looks = ["bash", "codemode"];
	// As Pi names them: an extension's tool keeps its - (pi/extensions/browser), an MCP server's
	// keeps [A-Za-z0-9_] only (mcp__context7__query_docs).
	const a25 = ["mcp__claude-in-chrome__navigate", "mcp__claude-in-chrome__browser_batch", "mcp__context7__query_docs", "mcp__context7__resolve_library_id",
		"mcp__linear__get_issue", "mcp__linear-server__get_issue", "mcp__linear_server__get_issue"];
	const never = ["edit", "write", "intercom", "contact_supervisor", "Agent", "SubagentWorkflow", "get_subagent_result",
		"steer_subagent", "get_goal", "create_goal", "advisor", "view_image", "mcp__blender__execute_blender_code", "mcp__claude_in_chrome__navigate",
		"mcp__filmcraft__x", "mcp__playwright__browser_click", "mcp__notcontext7__x", "mcp__notlinear__x", "mcp__xclaude-in-chrome__x",
		"mcp__blender__context7__x", "mcp__blender__linear__x", "mcp__linearx__x", "mcp__excalidraw__create_view", "list_mcp_resources", "list_mcp_resource_templates",
		"read_mcp_resource", "grep", "find", "some_future_tool"];
	for (const name of ALL) {
		const tools = role(name).tools;
		assert.ok(tools?.length && tools.every((t) => !t.startsWith("!")), `${name}: tools is an allow-list`);
		assert.deepEqual(tools.filter((t) => t.includes("*")), [], `${name}: no glob`);
		for (const tool of looks) assert.ok(allows(role(name), tool), `${name} should allow ${tool}`);
		for (const tool of never) assert.ok(!allows(role(name), tool), `${name} should refuse ${tool}`);
	}
	assert.ok(allows(role("dispatcher"), "ask_user_question"));
	for (const tool of ["read", "send_user_file", "web_search", "web_fetch", "bash_output", "bash_kill", "tool_search", ...a25]) assert.ok(!allows(role("dispatcher"), tool), `dispatcher should refuse ${tool}`);
});
