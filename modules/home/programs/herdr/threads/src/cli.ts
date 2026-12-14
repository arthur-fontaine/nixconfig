// herdr-threads: talks to the daemon's local API. Threads use `status`, `claim`, `release`,
// `propose` and `review`.
import { setting } from "./env.ts";
import { PRIORITIES, type Card, type Proposal } from "./types.ts";

const USAGE = `herdr-threads: the thread registry, from a shell

  herdr-threads review <id> <summary>     the card's work is done: move it to Review
  herdr-threads status <id> <sentence>    what its thread is doing now, shown on its row
  herdr-threads claim <id> <resource>     take an exclusive resource (ios-simulator, heavy-build,
                                         …); refused while another card holds it
  herdr-threads release <id> [resource]   give it back (all of them without one)
  herdr-threads propose <id> --title <title> --brief <text> [--project <name|key>]
                    [--ram <GB>] [--exclusive a,b] [--after k1,k2] [--when <condition>]…
                                         suggest a new thread for a task that isn't yours; the
                                         dispatcher's judge accepts it (a To-do card) or dismisses
                                         it at once. Don't wait for it
  herdr-threads proposals [--json]        what threads proposed, and what was decided
  herdr-threads proposal <pid> accept|dismiss [reason]
                                         reverse the judge's decision (accept makes the card;
                                         dismiss removes it if it hasn't started)
  herdr-threads quick <question…>        a quick thread: no project, no worktree, started at once;
                                         cleared after 3 days answered unless kept
  herdr-threads keep <id>                 keep an answered quick thread (it is never cleared)
  herdr-threads ls [column] [--json]      cards (backlog, todo, in_progress, review, done)
  herdr-threads show <id>                 one card, as JSON
  herdr-threads add <title> [--prompt <text>] [--project <name|key>] [--priority 0-3] [--todo] [--thread]
                    [--ram <GB>] [--exclusive a,b] [--after k1,k2] [--when <condition>]…
                                         it starts as a thread of its own (pi --role thread),
                                         in a worktree of its project; --thread says so again.
                                         With --todo it may start within a second: give what it
                                         needs before it starts here, not with a set after
  herdr-threads move <id> <column>
  herdr-threads open <id>                 an In progress thread: its Pi shown, or its session
                                         resumed in its space (after a restart)
  herdr-threads set <id> [--ram <GB>] [--exclusive a,b | none] [--after k1,k2 | none]
                    [--when <condition>]… [--when none]
                                         what a card needs before it starts: RAM, exclusive
                                         resources, cards done first, conditions in words (each
                                         judged by a model). On a started card --after and
                                         --when are refused: they would hold nothing back
  herdr-threads projects
  herdr-threads add-project <folder>      a repo no Herdr space is in yet
  herdr-threads daemon                    run the daemon (launchd does this)

  --url <url>   the daemon (default: $HERDR_THREADS_URL, else http://127.0.0.1:7742)

  A multi-line --prompt or --brief takes real line breaks inside its quotes: the shell keeps
  \\n as two characters (JSON.stringify's quoting does that), and so does the card.`;

/**
 * Why a text looks like line breaks that stayed escaped: \n written, no real line break. Only a
 * warning: a text may mean the two characters (a brief about escapes), so it is kept as given.
 */
export function escapedBreaks(flag: string, text: string | undefined): string | null {
  if (!text || text.includes("\n") || !text.includes("\\n")) return null;
  return `herdr-threads: ${flag} has \\n but no line break, kept as two characters. For line breaks, put real ones inside the quotes (a shell's "…" doesn't turn \\n into one).`;
}

function takeFlag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}

async function call(base: string, method: string, path: string, body?: unknown) {
  let res: Response;
  try {
    res = await fetch(base + path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new Error(`the registry daemon isn't answering at ${base} (launchctl kickstart -k gui/$(id -u)/org.nix-community.home.herdr-threads)`);
  }
  const out = await res.json() as any;
  if (!res.ok) throw new Error(out?.error ?? `HTTP ${res.status}`);
  return out;
}

/** --ram, --exclusive, --after and --when, as `add`, `set` and `propose` take them; null when none is given. */
function takeFactors(args: string[]): Record<string, unknown> | null {
  const ram = takeFlag(args, "--ram"), excl = takeFlag(args, "--exclusive"), after = takeFlag(args, "--after");
  const whens: string[] = [];
  for (let w = takeFlag(args, "--when"); w !== undefined; w = takeFlag(args, "--when")) whens.push(w);
  const list = (v: string) => (v === "none" ? [] : v.split(",").map((x) => x.trim()).filter(Boolean));
  const factors: Record<string, unknown> = {};
  if (ram !== undefined) factors.ramGB = Number(ram);
  if (excl !== undefined) factors.exclusive = list(excl);
  if (after !== undefined) factors.after = list(after);
  if (whens.length) factors.when = whens.includes("none") ? [] : whens;
  return Object.keys(factors).length ? factors : null;
}

async function projectKey(base: string, name: string): Promise<string> {
  const ps = (await call(base, "GET", "/api/projects")) as { key: string; name: string }[];
  const key = ps.find((p) => p.key === name || p.name === name)?.key;
  if (!key) throw new Error(`no project ${name}; known: ${ps.map((p) => p.name).join(", ")}`);
  return key;
}

const proposalLine = (p: Proposal) => `${p.id.padEnd(5)} ${p.state.padEnd(9)} from ${p.parent.padEnd(5)} ${p.title}${p.reason ? `  (${p.decidedBy === "arthur" ? "you" : "judge"}: ${p.reason}${p.card ? `, card ${p.card}` : ""})` : p.error ? `  (${p.needsYou ? "needs you, the judge gave up" : "not judged yet"}: ${p.error})` : ""}`;

const line = (c: Card) => `${c.id.padEnd(5)} ${c.column.padEnd(11)} ${PRIORITIES[c.priority].padEnd(6)} ${c.title}${c.waiting.length ? `  (waiting: ${c.waiting.join("; ")})` : ""}`;

const factorLines = (c: Card) => {
  const f = c.factors;
  return [line(c), `  ${f?.ramGB ?? 0} GB, ${f?.exclusive?.join(", ") || "no exclusive resource"}${f?.after?.length ? `, after ${f.after.join(", ")}` : ""}`,
    ...(f?.when ?? []).map((w: string) => `  when: ${w}`)].join("\n");
};

export async function cli(argv: string[]) {
  const args = [...argv];
  const json = args.includes("--json");
  if (json) args.splice(args.indexOf("--json"), 1);
  const base = (takeFlag(args, "--url") ?? setting(process.env, "URL") ?? `http://127.0.0.1:${setting(process.env, "PORT") ?? 7742}`).replace(/\/+$/, "");
  const [cmd, ...rest] = args;
  switch (cmd) {
    case "review": {
      const [id, ...words] = rest;
      if (!id || !words.length) throw new Error("usage: herdr-threads review <id> <summary>");
      const c = await call(base, "POST", `/api/cards/${encodeURIComponent(id)}/review`, { summary: words.join(" ") });
      console.log(`${c.id} moved to Review.`);
      return;
    }
    case "status": {
      const [id, ...words] = rest;
      if (!id || !words.length) throw new Error("usage: herdr-threads status <id> <one sentence>");
      const c = await call(base, "POST", `/api/cards/${encodeURIComponent(id)}/status`, { line: words.join(" ") });
      console.log(`${c.id}: ${c.line}`);
      return;
    }
    case "claim": {
      const [id, resource] = rest;
      if (!id || !resource) throw new Error("usage: herdr-threads claim <id> <resource>");
      const c = await call(base, "POST", `/api/cards/${encodeURIComponent(id)}/claim`, { resource });
      console.log(`${c.id} holds ${c.claims.join(", ")}`);
      return;
    }
    case "release": {
      const [id, resource] = rest;
      if (!id) throw new Error("usage: herdr-threads release <id> [resource]");
      const c = await call(base, "POST", `/api/cards/${encodeURIComponent(id)}/release`, resource ? { resource } : {});
      console.log(c.claims.length ? `${c.id} holds ${c.claims.join(", ")}` : `${c.id} holds nothing`);
      return;
    }
    case "propose": {
      const title = takeFlag(rest, "--title"), brief = takeFlag(rest, "--brief"), projectArg = takeFlag(rest, "--project");
      const factors = takeFactors(rest);
      const [id] = rest;
      const warning = escapedBreaks("--brief", brief);
      if (warning) console.error(warning);
      if (!id || !title || !brief) throw new Error("usage: herdr-threads propose <id> --title <title> --brief <text> [--project <name|key>] [--ram <GB>] [--exclusive a,b] [--after k1,k2] [--when <condition>]…");
      const body: Record<string, unknown> = { title, brief };
      if (projectArg) body.project = await projectKey(base, projectArg);
      if (factors) body.factors = factors;
      const p = await call(base, "POST", `/api/cards/${encodeURIComponent(id)}/propose`, body) as Proposal;
      console.log(json ? JSON.stringify(p, null, 2) : `${p.id} proposed (${p.title}). The dispatcher's judge decides on its own; nothing comes back to you. Go on with your task.`);
      return;
    }
    case "proposals": {
      const ps = (await call(base, "GET", "/api/proposals")) as Proposal[];
      console.log(json ? JSON.stringify(ps, null, 2) : ps.map(proposalLine).join("\n") || "no proposals");
      return;
    }
    case "proposal": {
      const [pid, verb, ...words] = rest;
      const to = verb === "accept" ? "accepted" : verb === "dismiss" ? "dismissed" : null;
      if (!pid || !to) throw new Error("usage: herdr-threads proposal <pid> accept|dismiss [reason]");
      const r = await call(base, "POST", `/api/proposals/${encodeURIComponent(pid)}/override`, words.length ? { to, reason: words.join(" ") } : { to });
      console.log(json ? JSON.stringify(r, null, 2) : [proposalLine(r.proposal), ...(r.note ? [`  ${r.note}`] : [])].join("\n"));
      return;
    }
    case "quick": {
      if (!rest.length) throw new Error("usage: herdr-threads quick <question>");
      const c = await call(base, "POST", "/api/quick", { prompt: rest.join(" ") });
      console.log(json ? JSON.stringify(c, null, 2) : line(c));
      return;
    }
    case "keep": {
      if (!rest[0]) throw new Error("usage: herdr-threads keep <id>");
      const c = await call(base, "POST", `/api/cards/${encodeURIComponent(rest[0])}/keep`, {});
      console.log(`${c.id} kept.`);
      return;
    }
    case "ls": {
      const cards = (await call(base, "GET", "/api/cards")) as Card[];
      const shown = rest[0] ? cards.filter((c) => c.column === rest[0]) : cards;
      console.log(json ? JSON.stringify(shown, null, 2) : shown.map(line).join("\n") || "no cards");
      return;
    }
    case "show": console.log(JSON.stringify(await call(base, "GET", `/api/cards/${encodeURIComponent(rest[0] ?? "")}`), null, 2)); return;
    case "add": {
      const prompt = takeFlag(rest, "--prompt");
      const warning = escapedBreaks("--prompt", prompt);
      if (warning) console.error(warning);
      const projectArg = takeFlag(rest, "--project");
      const priority = takeFlag(rest, "--priority");
      const factors = takeFactors(rest);
      const todo = rest.includes("--todo");
      const title = rest.filter((a) => a !== "--todo" && a !== "--thread").join(" ");
      const project = projectArg ? await projectKey(base, projectArg) : undefined;
      const c = await call(base, "POST", "/api/cards", {
        title, prompt, project, priority: priority === undefined ? undefined : Number(priority), column: todo ? "todo" : "backlog", ...(factors ? { factors } : {}),
      });
      console.log(json ? JSON.stringify(c, null, 2) : factors ? factorLines(c) : line(c));
      return;
    }
    case "open": {
      const r = await call(base, "POST", `/api/cards/${encodeURIComponent(rest[0] ?? "")}/open`, {});
      console.log(`${rest[0]}: ${r.how} in ${r.thread.terminal}`);
      return;
    }
    case "move": console.log(line(await call(base, "POST", `/api/cards/${encodeURIComponent(rest[0] ?? "")}/move`, { column: rest[1] }))); return;
    case "set": {
      const factors = takeFactors(rest);
      if (!rest[0] || !factors) throw new Error("usage: herdr-threads set <id> [--ram <GB>] [--exclusive a,b | none] [--after k1,k2 | none] [--when <condition>]…");
      const body: Record<string, unknown> = { factors };
      const c = await call(base, "PATCH", `/api/cards/${encodeURIComponent(rest[0])}`, body);
      console.log(json ? JSON.stringify(c, null, 2) : factorLines(c));
      return;
    }
    case "projects": {
      const ps = await call(base, "GET", "/api/projects");
      console.log(json ? JSON.stringify(ps, null, 2) : ps.map((p: any) => `${p.name}\t${p.root}`).join("\n"));
      return;
    }
    case "add-project": {
      const { resolve } = await import("node:path");
      const p = await call(base, "POST", "/api/projects", { folder: resolve(rest[0] ?? ".") });
      console.log(`${p.name}\t${p.root}`);
      return;
    }
    case "daemon": { const { main } = await import("./daemon.ts"); await main(); return; }
    default: console.log(USAGE); if (cmd && cmd !== "help" && cmd !== "--help") process.exitCode = 2;
  }
}

if (import.meta.main) {
  cli(process.argv.slice(2)).catch((e) => { console.error(`herdr-threads: ${(e as Error).message}`); process.exit(1); });
}
