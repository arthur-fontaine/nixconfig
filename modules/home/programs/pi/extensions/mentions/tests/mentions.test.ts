import assert from "node:assert/strict";
import { test } from "node:test";
import { matchingPeers, mentionAt, type Peer } from "../mentions.ts";

const peers: Peer[] = [
	{ name: "api-worker", cwd: "/api" },
	{ name: "Research", cwd: "/docs" },
	{ name: "subagent-chat-1a2b", cwd: "/x", unnamed: true },
	{ name: "api", cwd: "/api" },
];

test("mentionAt reads the @ word ending at the cursor", () => {
	assert.equal(mentionAt("@ap", 3), "@ap");
	assert.equal(mentionAt("ask @re", 7), "@re");
	assert.equal(mentionAt("ask @", 5), "@");
	assert.equal(mentionAt("mail a@b", 8), undefined);
	assert.equal(mentionAt("@api hello", 10), undefined);
	assert.equal(mentionAt("@api hello", 4), "@api");
});

test("matchingPeers filters by prefix, named sessions first", () => {
	assert.deepEqual(
		matchingPeers(peers, "@").map((p) => p.name),
		["api", "api-worker", "Research", "subagent-chat-1a2b"],
	);
	assert.deepEqual(
		matchingPeers(peers, "@API-").map((p) => p.name),
		["api-worker"],
	);
});
