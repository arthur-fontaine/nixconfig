import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

// What the service answered /bridge on 2026-12-01 for a login without a Trusted Devices token.
const UNTRUSTED = {
	error: { message: "elevated session requires a trusted device", resource: "untrusted_device", sub_reason: "", type: "permission_error" },
	request_id: "req_test",
	type: "error",
};
const OTHER_403 = { error: { message: "Remote Control is disabled for your organization", type: "permission_error" }, type: "error" };

let server: http.Server;
let api: typeof import("../api.ts");

before(async () => {
	server = http.createServer((req, res) => {
		res.writeHead(403, { "content-type": "application/json" });
		res.end(JSON.stringify(req.url?.includes("other") ? OTHER_403 : UNTRUSTED));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	process.env.PI_REMOTE_CONTROL_API = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	api = await import("../api.ts");
});
after(() => server.close());

test("a 403 untrusted_device without a device token says to let Claude Code enroll the Mac", async () => {
	await assert.rejects(api.bridge({ accessToken: "t" }, "cse_test"), (e: Error) => {
		assert.match(e.message, /elevated session requires a trusted device/);
		assert.match(e.message, /no Trusted Devices token/);
		assert.match(e.message, /start `claude` and run \/remote-control once/);
		return true;
	});
});

test("a 403 untrusted_device with a device token says the token was refused", async () => {
	await assert.rejects(api.bridge({ accessToken: "t", trustedDeviceToken: "d" }, "cse_test"), (e: Error) => {
		assert.match(e.message, /refused this Mac's Trusted Devices token/);
		assert.match(e.message, /claude auth logout` and `claude auth login`, then start `claude` and run \/remote-control once/);
		return true;
	});
});

test("creating the session gets the same hint", async () => {
	await assert.rejects(api.createSession({ accessToken: "t" }, "title", "/tmp"), /run \/remote-control once/);
});

test("other 403s keep their own message", async () => {
	await assert.rejects(api.bridge({ accessToken: "t" }, "cse_other"), (e: Error) => {
		assert.match(e.message, /disabled for your organization/);
		assert.doesNotMatch(e.message, /remote-control once|claude auth/);
		return true;
	});
});

test("untrustedDevice() tells the refusal apart", async () => {
	const e = await api.bridge({ accessToken: "t" }, "cse_test").catch((e) => e);
	assert.equal(api.untrustedDevice(e), true);
	const other = await api.bridge({ accessToken: "t" }, "cse_other").catch((e) => e);
	assert.equal(api.untrustedDevice(other), false);
});
