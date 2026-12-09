// What the thread checks share: a daemon of their own, a project, a thread card, and cleanup
// that closes everything they made. Herdr is reached through herdr-app, so HERDR_APP_HOME picks
// the window (a sandbox's: scripts/sandbox); without one, threads start through hc.
//   --port <n>      the daemon's local API (MCP on n + 1)
//   --bin <path>    an installed herdr-threads (nix's), else src/ run by this node
//   --pi '<json>'   what a thread runs instead of pi (default: a shell that sleeps)
//   --project <dir> a repo to start the thread in (default: a scratch repo under /tmp)
//   --keep-until <file>  close nothing before that file exists (60 s at most): a scripted
//                   thread writes what it recorded when it exits
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ok = (m: string) => console.log(`ok - ${m}`);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function options(argv = process.argv.slice(2)) {
  const take = (name: string) => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
  return {
    port: Number(take("--port") ?? 17752),
    bin: take("--bin"),
    // Stays alive as a thread would, costs nothing: the argv pi would get lands in $1….
    pi: JSON.parse(take("--pi") ?? '["sh", "-c", "sleep 600", "thread"]') as string[],
    project: take("--project"),
    keepUntil: take("--keep-until"),
    flags: new Set(argv.filter((a) => a.startsWith("--"))),
  };
}

// --json right after the command: after `--` it would go to the program run.
export const hc = (cmd: string, ...args: string[]) => JSON.parse(execFileSync("hc", [cmd, "--json", ...args], { encoding: "utf8" }));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.email=kanban@example.invalid", "-c", "user.name=kanban", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();

export async function setup(o: ReturnType<typeof options>) {
  const cleanups: (() => void)[] = [];
  const dir = mkdtempSync(join(tmpdir(), "herdr-threads-thread-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  let repo = o.project;
  if (!repo) {
    // A scratch repo with a linked worktree, so the thread's goes beside it, under /tmp.
    const scratch = realpathSync(mkdtempSync("/tmp/hk-thread-"));
    repo = join(scratch, "main");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    git(repo, "commit", "-q", "--allow-empty", "-m", "scratch");
    git(repo, "worktree", "add", "-q", "-b", "wt-a", join(scratch, "wt-a"));
    cleanups.push(() => rmSync(scratch, { recursive: true, force: true }));
  }
  const cliPath = new URL("../../src/cli.ts", import.meta.url).pathname;
  const daemonArgv = o.bin ? [o.bin, "daemon"] : [process.execPath, new URL("../../src/daemon.ts", import.meta.url).pathname];
  const cli = `${o.bin ?? `${process.execPath} ${cliPath}`} --url http://127.0.0.1:${o.port}`;
  const daemon = spawn(daemonArgv[0], daemonArgv.slice(1), {
    env: {
      ...process.env, HERDR_THREADS_STATE_DIR: dir, HERDR_THREADS_PORT: String(o.port), HERDR_THREADS_MCP_PORT: String(o.port + 1),
      HERDR_THREADS_TICK_MS: "2000", HERDR_THREADS_CLI: cli, HERDR_THREADS_PI: JSON.stringify(o.pi),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  daemon.stdout.on("data", (d) => (logs += d));
  daemon.stderr.on("data", (d) => (logs += d));
  for (let i = 0; i < 50 && !logs.includes("herdr-threads on"); i++) await sleep(100);
  if (!logs.includes("herdr-threads on")) {
    daemon.kill();
    for (const f of cleanups) f();
    throw new Error(`the daemon didn't start:\n${logs}`);
  }
  ok(`daemon ${daemonArgv.join(" ")} on ${o.port}, state in ${dir}`);

  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${o.port}/api${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const out = await r.json() as any;
    if (!r.ok) throw new Error(`${method} ${path}: ${out.error}`);
    return out;
  };
  await api("PATCH", "/settings", { minFreeRamGB: 0 });
  const project = await api("POST", "/projects", { folder: repo });

  let card: any = null;
  const until = async (what: string, test: (c: any) => boolean, seconds = 60) => {
    for (let i = 0; i < seconds * 4; i++) {
      card = await api("GET", `/cards/${card.id}`);
      if (test(card)) return card;
      await sleep(250);
    }
    throw new Error(`timed out waiting for ${what}: ${JSON.stringify(card)}\n${logs}`);
  };

  /** A thread card in To-do; resolves once the daemon has started it. */
  async function startThread(title: string, prompt: string) {
    card = await api("POST", "/cards", { title, prompt, project: project.key, priority: 2, column: "todo", launch: "thread" });
    ok(`card ${card.id} created in To-do, launch thread, project ${project.name}`);
    // Whatever happens next, what the thread made goes.
    cleanups.unshift(() => closeThread(card, repo!));
    return until("the thread to start", (c) => Boolean(c.thread?.terminal));
  }

  async function teardown() {
    for (let i = 0; o.keepUntil && i < 240 && !existsSync(o.keepUntil); i++) await sleep(250);
    daemon.kill();
    for (const f of cleanups) { try { f(); } catch (e) { console.error(`cleanup: ${(e as Error).message}`); } }
  }
  return { api, cli, project, repo, logs: () => logs, until, startThread, teardown, card: () => card };
}

// The thread's space (or its terminal), its children, its worktree and branch.
function closeThread(card: any, repo: string) {
  const t = card?.thread;
  if (!t) return;
  for (const w of hc("ls").terminals.filter((x: any) => x.parent === t.terminal)) { try { hc("kill", w.address); } catch {} }
  // A space only Herdr knows by the labels of an `hc run` (no window) has nothing to close.
  if (t.space) {
    try { execFileSync("herdr-app", ["do", "space.close", "--id", t.space, "--confirmed", "true"]); ok(`closed space ${t.space}`); }
    catch (e) { console.error(`couldn't close space ${t.space}: ${e}`); }
  }
  try { hc("kill", t.terminal); } catch {}
  if (t.branch) {
    try { git(repo, "worktree", "remove", "--force", t.folder); git(repo, "branch", "-D", t.branch); git(repo, "worktree", "prune"); ok(`removed worktree ${t.folder} and branch ${t.branch}`); }
    catch (e) { console.error(`couldn't remove ${t.folder}: ${(e as Error).message}`); }
  }
}
