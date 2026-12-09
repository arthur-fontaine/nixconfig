// Live check of the Remote Control protocol against the real service, with Claude Code's login:
// creates a session, attaches as its worker, posts one event, reads it back, then archives it.
// Not a unit test (no .test.ts): it needs the network and a login. Run it alone:
//   node modules/home/programs/pi/extensions/remote-control/tests/live-smoke.ts
// Sessions it couldn't archive are kept in ~/.cache/pi-remote-control/smoke-pending.json and
// archived on the next run. Tokens are never printed.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archiveSession, bridge, createSession, headers, HttpError, loadCredentials, Worker } from "../../_shared/claude-api.ts";

const API = process.env.PI_REMOTE_CONTROL_API?.replace(/\/+$/, "") || "https://api.anthropic.com";
const PENDING = path.join(os.homedir(), ".cache", "pi-remote-control", "smoke-pending.json");

const mask = (s: string) => s.replace(/[A-Za-z0-9_\-.]{40,}/g, "<redacted>");
const describe = (e: unknown) => mask(e instanceof HttpError ? `${e.message} ${JSON.stringify(e.body)}` : e instanceof Error ? e.message : String(e));

async function readPending(): Promise<string[]> {
	try {
		return JSON.parse(await readFile(PENDING, "utf8"));
	} catch {
		return [];
	}
}
async function writePending(ids: string[]) {
	await mkdir(path.dirname(PENDING), { recursive: true });
	await writeFile(PENDING, JSON.stringify([...new Set(ids)], null, 1) + "\n");
}

let failed = false;
async function step<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
	try {
		const value = await run();
		console.log(`ok    ${name}`);
		return value;
	} catch (e) {
		failed = true;
		console.log(`FAIL  ${name}: ${describe(e)}`);
		return undefined;
	}
}

const creds = await step("read Claude Code's login", loadCredentials);
if (!creds) process.exit(1);
console.log(`      Trusted Devices token: ${creds.trustedDeviceToken ? "present" : "absent"}`);

const pending = await readPending();
let refused = false;
for (const id of [...pending]) {
	const done = await step(`archive ${id} left by an earlier run`, () =>
		archiveSession(creds, id).then(
			() => true,
			(e) => {
				refused ||= e instanceof HttpError && e.status === 403;
				throw e;
			},
		),
	);
	if (done) pending.splice(pending.indexOf(id), 1);
}
await writePending(pending);
// A new session would be refused the same way and could not be archived either.
if (refused) {
	console.log("smoke test FAILED: the service refuses this login; not creating another session it couldn't archive");
	process.exit(1);
}

const session = await step("POST /v1/code/sessions", () => createSession(creds, "pi remote-control smoke test", process.cwd()));
if (session) {
	await writePending([...pending, session.id]);
	console.log(`      ${session.id}`);
	const grant = await step("POST /bridge", () => bridge(creds, session.id));
	if (grant) {
		const worker = new Worker(session.id, grant);
		await step("PUT /worker", () => worker.setState({ worker_status: "idle", requires_action_details: null, external_metadata: {} }));
		await step("POST /worker/heartbeat", () => worker.heartbeat());
		const marker = `smoke ${randomUUID()}`;
		await step("POST /worker/events", () =>
			worker.postEvents([{ type: "user", message: { role: "user", content: [{ type: "text", text: marker }] }, uuid: randomUUID(), session_id: session.id, parent_tool_use_id: null }]),
		);
		await step("GET /worker/events/stream opens", async () => {
			const abort = new AbortController();
			const timer = setTimeout(() => abort.abort(), 3000);
			try {
				for await (const _ of worker.stream(0, abort.signal));
			} catch (e) {
				if (!abort.signal.aborted) throw e;
			} finally {
				clearTimeout(timer);
			}
		});
		await step("GET /events reads the event back", async () => {
			const res = await fetch(`${API}/v1/code/sessions/${session.id}/events?limit=20&sort_order=desc`, {
				headers: headers(creds.accessToken, creds.trustedDeviceToken),
				signal: AbortSignal.timeout(15_000),
			});
			const text = await res.text();
			if (!res.ok) throw new HttpError(res.status, text, "Reading the events");
			if (!text.includes(marker)) throw new Error("the posted event is not in the session's events");
		});
	}
	const archived = await step("POST /archive", () => archiveSession(creds, session.id).then(() => true));
	if (archived) await writePending(pending);
}

console.log(failed ? "smoke test FAILED" : "smoke test passed");
process.exit(failed ? 1 : 0);
