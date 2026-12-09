// herdr-kanban's daemon: the local API, the scheduler, and (when enabled) MCP on the LAN.
import { homedir } from "node:os";
import { Kanban } from "./kanban.ts";
import { localApi } from "./local-api.ts";
import { mcpHttp } from "./mcp.ts";
import { Lan } from "./lan.ts";

export const DEFAULT_PORT = 7742; // nix-editor's lsp-bridge has 7741
export const DEFAULT_MCP_PORT = 7744; // the lsp-bridge also has 7743 (its HTTP side)

export async function main(env = process.env) {
  const dir = env.HERDR_KANBAN_STATE_DIR ?? `${homedir()}/.local/share/herdr-kanban`;
  const port = Number(env.HERDR_KANBAN_PORT ?? DEFAULT_PORT);
  const mcpPort = Number(env.HERDR_KANBAN_MCP_PORT ?? DEFAULT_MCP_PORT);
  const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);

  const k = new Kanban({
    dir, cli: env.HERDR_KANBAN_CLI, log,
    // Whose ~/.herdr the threads without a project live in: a test's own, not the person's.
    home: env.HERDR_KANBAN_HOME, tickMs: env.HERDR_KANBAN_TICK_MS ? Number(env.HERDR_KANBAN_TICK_MS) : undefined,
    // A test's stand-in for `pi` in the threads it starts (a JSON argv).
    pi: env.HERDR_KANBAN_PI ? JSON.parse(env.HERDR_KANBAN_PI) : undefined,
    // The same for the judge's `pi --print` (E15).
    judgePi: env.HERDR_KANBAN_JUDGE_PI ? JSON.parse(env.HERDR_KANBAN_JUDGE_PI) : undefined,
    // A daemon with a state of its own is a test's, even one started by hand: it finds no
    // projects in Herdr unless told to.
    discover: env.HERDR_KANBAN_DISCOVER ? env.HERDR_KANBAN_DISCOVER !== "0" : !env.HERDR_KANBAN_STATE_DIR,
  });
  const lan = new Lan(mcpHttp(k, (client) => log(`pairing asked by ${client}`)), mcpPort, env.HERDR_KANBAN_NAME ?? "Herdr Kanban", log);
  const api = localApi(k, {
    onSettings: () => lan.set(k.store.settings().mcpEnabled),
    mcp: () => lan.status(),
  });

  await new Promise<void>((resolve, reject) => {
    api.once("error", reject);
    api.listen(port, "127.0.0.1", () => resolve());
  });
  log(`herdr-kanban on 127.0.0.1:${port}, state in ${dir}`);
  await lan.set(k.store.settings().mcpEnabled);
  k.start();

  const quit = () => {
    lan.stop();
    k.stop();
    k.store.saveNow();
    process.exit(0);
  };
  process.on("SIGTERM", quit);
  process.on("SIGINT", quit);
}

if (import.meta.main) await main();
