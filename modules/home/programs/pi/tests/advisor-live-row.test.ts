// The advisor's transcript row, replayed from a real Fable advisor stream (fixtures/advisor-stream,
// recorded by advisor-check: its server_tool_use came 5.6s before its result). The SSE goes in chunk
// by chunk, as the relay received it, through pi-claude-code's own AnthropicCapture, EventTranslator
// and extension (index.ts), drawn by a stand-in for Pi's transcript that keeps Pi's rules: an entry
// whose renderer returns nothing is not added, every entry added sits under a blank line.
//
//   ADVISOR_PKG=<pi-claude-code with node_modules> node --experimental-transform-types --test advisor-live-row.test.ts
// tests/advisor-live-row sets it up from the package rebuild builds.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const pkg = process.env.ADVISOR_PKG;
if (!pkg) throw new Error("ADVISOR_PKG: the pi-claude-code package to test (see tests/advisor-live-row)");
const { default: extension } = await import(path.join(pkg, "src/index.ts"));
const { AnthropicCapture } = await import(path.join(pkg, "src/turn-relay.ts"));
const { EventTranslator } = await import(path.join(pkg, "src/stream.ts"));

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/advisor-stream");
const body = fs.readFileSync(path.join(fixture, "response-body"));
// The chunks as they arrived: "<ms> <bytes>" per line.
const chunks: Buffer[] = [];
for (let offset = 0, lines = fs.readFileSync(path.join(fixture, "response-times"), "utf8").trim().split("\n"), i = 0; i < lines.length; i++) {
  const size = Number(lines[i]!.split(" ")[1]);
  chunks.push(body.subarray(offset, (offset += size)));
}
const startChunk = chunks.findIndex((c) => c.includes('"type":"server_tool_use"'));
const resultChunk = chunks.findIndex((c) => c.includes('"type":"advisor_tool_result"'));
assert.ok(startChunk >= 0 && resultChunk > startChunk, "the fixture has the advisor's start and result in separate chunks");

type Entry = { type: "custom"; id: string; customType: string; data: unknown };
type Renderer = (entry: Entry, options: { expanded: boolean }, theme: unknown) => { render(width: number): string[] } | undefined;
const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };

/** Pi as the extension sees it, for one session, with its transcript of custom entries. */
function piHost(sessionId = "s1") {
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const renderers = new Map<string, Renderer>();
  const entries: Entry[] = [];
  const chat: Array<{ entry: Entry; row: { render(width: number): string[] } }> = [];
  let expanded = false;
  const state = { working: undefined as string | undefined };
  const ctx = { hasUI: true, ui: { setWorkingMessage: (text?: string) => (state.working = text), theme }, sessionManager: { getSessionId: () => sessionId } };
  // Pi's addCustomEntryToChat: no component, no row (and no blank line).
  const draw = (entry: Entry) => {
    const row = renderers.get(entry.customType)?.(entry, { expanded }, theme);
    if (row) chat.push({ entry, row });
  };
  const api = {
    registerProvider() {},
    registerCommand() {},
    getSettings: () => ({ advisorModel: "fable" }),
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    registerEntryRenderer(type: string, renderer: Renderer) {
      renderers.set(type, renderer);
    },
    appendEntry(customType: string, data: unknown) {
      const entry: Entry = { type: "custom", id: `entry-${entries.length + 1}`, customType, data };
      entries.push(entry);
      draw(entry);
    },
  };
  const pi = new Proxy(api, { get: (target, key) => (key in target ? target[key as keyof typeof target] : () => undefined) });
  return {
    pi,
    entries,
    state,
    load: () => extension(pi),
    async emit(name: string, event: unknown = {}) {
      for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
    },
    /** The transcript's custom entries as the terminal shows them: a blank line, then the row. */
    screen: () => chat.flatMap(({ row }) => ["", ...row.render(80).map((line) => line.trimEnd())]),
    /** Ctrl+O: Pi sets every row again, through its renderer. */
    expand(open: boolean) {
      expanded = open;
      const kept = chat.splice(0).map(({ entry }) => entry);
      kept.forEach(draw);
    },
    /** A resumed session: the transcript drawn anew from the saved entries. */
    redraw(saved: Entry[]) {
      chat.splice(0);
      saved.forEach(draw);
    },
  };
}

const RECORDED_ID = "srvtoolu_01STpVG5L9E5gghG6iRXV5rn";
let replays = 0;

/**
 * The recorded response, chunk by chunk, as the relay hands it to the stream translator. Each
 * replay is a new advisor call (its id changed, same length): rows are kept once per call id.
 */
function replay(sessionId: string, upTo = chunks.length, onChunk: (index: number) => void = () => {}) {
  const id = RECORDED_ID.slice(0, -4) + String(++replays).padStart(4, "0");
  const model = { api: "anthropic-messages", provider: "claude-code", id: "claude-opus-5-5", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const output = { role: "assistant", content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: {} }, stopReason: "pending" };
  const translator = new EventTranslator(model, output, { push() {} }, new Set(), sessionId);
  const capture = new AnthropicCapture((event: unknown) => translator.event(event));
  for (let i = 0; i < upTo; i++) {
    capture.feed(Buffer.from(chunks[i]!.toString("latin1").replaceAll(RECORDED_ID, id), "latin1"));
    onChunk(i);
  }
}

const advisorLines = (screen: string[]) => screen.filter((line) => line.includes("Advisor"));

// A resumed session runs in a fresh process: nothing of the live call is left in memory.
if (process.env.ADVISOR_RESUME) {
  const host = piHost();
  host.load();
  await host.emit("session_start");
  host.redraw(JSON.parse(process.env.ADVISOR_RESUME));
  process.stdout.write(JSON.stringify(host.screen()));
} else {
  test("the Advisor row is drawn as soon as the advisor starts reading, then becomes the finished row", async () => {
    const host = piHost();
    host.load();
    await host.emit("session_start");
    await host.emit("turn_start");
    let whileAdvising: string[] | undefined;
    let workingWhileAdvising: string | undefined;
    replay("s1", chunks.length, (i) => {
      if (i === resultChunk - 1) {
        whileAdvising = host.screen();
        workingWhileAdvising = host.state.working;
      }
    });
    // Between the server_tool_use and its result, the 5.6s Fable read: a running row.
    assert.equal(workingWhileAdvising, "Advising (Fable)…");
    assert.equal(advisorLines(whileAdvising!).length, 1, `a row while the advisor reads, got ${JSON.stringify(whileAdvising)}`);
    assert.match(advisorLines(whileAdvising!)[0]!, /Advisor \(Fable\) reviewing the conversation…/u);

    // Once the result came: that row reads as finished, and it is the only one, with one blank line.
    assert.deepEqual(host.screen(), ["", " ⦁ Advisor (Fable) reviewed the conversation"]);
    assert.equal(host.state.working, undefined);
    // advisor-check reads the outcome from the session's entries.
    const outcomes = host.entries.map((entry) => (entry.data as { outcome?: unknown }).outcome).filter(Boolean);
    assert.deepEqual(outcomes, [{ kind: "reviewed", encrypted: true }]);

    // Ctrl+O sets every row again: still one, open on why there is no advice to show.
    host.expand(true);
    assert.deepEqual(host.screen(), ["", " ⦁ Advisor (Fable) reviewed the conversation", "   ⎿  Guidance is encrypted, not readable"]);
    host.expand(false);
    assert.deepEqual(host.screen(), ["", " ⦁ Advisor (Fable) reviewed the conversation"]);

    // Resumed later, in a new process: the same single row.
    const resumed = execFileSync(process.execPath, ["--experimental-transform-types", "--no-warnings", fileURLToPath(import.meta.url)], {
      env: { ...process.env, ADVISOR_RESUME: JSON.stringify(host.entries) },
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(resumed), ["", " ⦁ Advisor (Fable) reviewed the conversation"]);
  });

  test("an advisor call cut off mid-stream (Esc, a broken stream) stops reading as running when the turn ends", async () => {
    const host = piHost("s2");
    host.load();
    await host.emit("session_start");
    await host.emit("turn_start");
    replay("s2", resultChunk);
    assert.match(advisorLines(host.screen())[0] ?? "", /reviewing the conversation…/u);
    // Pi ends an aborted or failed turn with message_end, turn_end and agent_end.
    await host.emit("message_end", { message: { role: "assistant", stopReason: "aborted" } });
    await host.emit("turn_end", { message: { role: "assistant", stopReason: "aborted" } });
    await host.emit("agent_end", { messages: [] });
    assert.deepEqual(host.screen(), ["", " ⦁ Advisor (Fable) interrupted"]);
    assert.equal(host.state.working, undefined);
  });

  test("two instances of the extension on one session (after a reload) draw one row", async () => {
    const host = piHost("s3");
    host.load();
    host.load();
    await host.emit("session_start");
    await host.emit("turn_start");
    replay("s3");
    assert.deepEqual(host.screen(), ["", " ⦁ Advisor (Fable) reviewed the conversation"]);
  });
}
