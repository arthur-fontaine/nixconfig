// The stateless judge (model.json judge, O6): the registry's only call to a model (R11). One
// decision per call: `pi --print` in the dispatcher's role (A23), in a fresh session named
// judge-<card or proposal>, with no tools, skills, context files nor history: what it decides
// and the facts it needs, under 10k tokens, and a JSON answer. Two questions: whether a card's
// condition in words holds ({met, reason}, E15), and whether a thread's proposal becomes a
// thread ({accept, reason}, E17, A12).
import { mkdir } from "node:fs/promises";
import { CONV_JUDGE_ROLE } from "../../conventions/roles.js";
import roles from "../../conventions/roles.json" with { type: "json" };
import { run } from "./run.ts";
import type { Card, Proposal } from "./types.ts";

export interface Verdict { met: boolean; reason: string }

/** What the judge is asked: one condition of one card, and the facts the registry has. */
export interface JudgeQuestion { card: Card; condition: string; facts: string[] }

export type Judge = (q: JudgeQuestion) => Promise<Verdict>;

/** A model call that doesn't answer in time is an unmet condition. */
export const JUDGE_TIMEOUT_MS = 120_000;
/** A met or unmet condition is asked again after this, while its card waits (model.json). */
export const JUDGE_AGAIN_MS = 30 * 60_000;
// The prompt's share of the 10k context: Pi's own system prompt and the role's come on top.
const MAX_PROMPT = 6_000;
const MAX_TASK = 1_500;
const MAX_REASON = 300;

export const JUDGE_SESSION_PREFIX = "judge-";

export function judgePrompt(q: JudgeQuestion): string {
  const task = q.card.prompt.trim().slice(0, MAX_TASK);
  const text = `You are the registry's judge. Decide one thing: whether a condition holds now, so a waiting task may start. You have no tools and no history: decide from what is below only. When it doesn't settle the question, answer met false and say what is missing.

Condition: ${JSON.stringify(q.condition)}

The task it holds back: ${q.card.id} "${q.card.title}"${task ? `\n${task}${q.card.prompt.length > MAX_TASK ? " […]" : ""}` : ""}

Facts:
${q.facts.map((f) => `- ${f}`).join("\n")}

Answer with one JSON object and nothing else: {"met": true or false, "reason": "<one sentence>"}`;
  return text.length > MAX_PROMPT ? `${text.slice(0, MAX_PROMPT - 200)}\n[…]\n\nAnswer with one JSON object and nothing else: {"met": true or false, "reason": "<one sentence>"}` : text;
}

// The answer's last `{"<key>": <boolean>, "reason": …}` object, or null.
function parseLast(out: string, key: string): { yes: boolean; reason: string } | null {
  for (const m of [...out.matchAll(/\{[^{}]*\}/g)].reverse()) {
    try {
      const v = JSON.parse(m[0]);
      if (typeof v?.[key] === "boolean" && typeof v.reason === "string" && v.reason.trim()) {
        return { yes: v[key], reason: v.reason.trim().replace(/\s+/g, " ").slice(0, MAX_REASON) };
      }
    } catch {}
  }
  return null;
}

/** The last `{"met": …, "reason": …}` object of the answer, or null. */
export function parseVerdict(out: string): Verdict | null {
  const v = parseLast(out, "met");
  return v && { met: v.yes, reason: v.reason };
}

// ---- Proposals (E17) ----

export interface ProposalVerdict { accept: boolean; reason: string }

/** A thread's proposal, the thread that made it, and the threads already open. */
export interface ProposalQuestion { proposal: Proposal; parent: Card | null; project: string | null; open: Card[] }

export type ProposalJudge = (q: ProposalQuestion) => Promise<ProposalVerdict>;

/** model.json: a proposal's answer is expected within 60 s. */
export const PROPOSAL_TIMEOUT_MS = 60_000;
/**
 * A proposal the judge gave no decision on stays judging (the person's decision, A12: nothing
 * invented). It is asked again at the next pass once, then at this pace, so a judge that keeps
 * failing isn't a model call every 15 s.
 */
export const PROPOSAL_RETRY_MS = 5 * 60_000;
/** After this many calls without a decision, the judge isn't asked again: the person decides. */
export const PROPOSAL_MAX_TRIES = 5;
const MAX_BRIEF = 2_000, MAX_PARENT = 800, MAX_OPEN = 30;
const COLUMN_WORDS: Record<string, string> = { backlog: "backlog", todo: "up next", in_progress: "in progress", review: "in review", done: "done" };

export function proposalPrompt(q: ProposalQuestion): string {
  const p = q.proposal, parent = q.parent;
  const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)} […]` : t);
  const f = p.factors;
  const conditions = [f?.ramGB ? `${f.ramGB} GB of RAM` : "", ...(f?.exclusive ?? []).map((x) => `holds ${x}`), ...(f?.after ?? []).map((x) => `after ${x}`), ...(f?.when ?? [])].filter(Boolean);
  const answer = `Answer with one JSON object and nothing else: {"accept": true or false, "reason": "<one sentence>"}`;
  const text = `You are the registry's judge, for the dispatcher. A running thread proposes a new thread: decide whether it starts (accept) or not (dismiss). You have no tools and no history: decide from what is below only. The person sees your decision and may reverse it.

Accept a task that stands on its own, that a fresh session can start from its brief, and that no open thread already covers. Dismiss a duplicate of an open thread, a step the proposing thread should do itself, or a proposal too vague to act on.

The proposal: ${p.id} ${JSON.stringify(p.title)}
${clip(p.brief.trim(), MAX_BRIEF)}
Project: ${q.project ?? "none"}. Conditions before it starts: ${conditions.join("; ") || "none"}.

The thread that proposes it: ${parent ? `${parent.id} ${JSON.stringify(parent.title)} (${COLUMN_WORDS[parent.column]})${parent.line ? `, doing now: ${parent.line}` : ""}
${clip(parent.prompt.trim(), MAX_PARENT)}` : `${p.parent} (gone)`}

Open threads (${q.open.length}):
${q.open.slice(0, MAX_OPEN).map((c) => `- ${c.id} ${JSON.stringify(c.title.slice(0, 120))} (${COLUMN_WORDS[c.column]})`).join("\n") || "- none"}${q.open.length > MAX_OPEN ? `\n- … ${q.open.length - MAX_OPEN} more` : ""}

${answer}`;
  return text.length > MAX_PROMPT ? `${text.slice(0, MAX_PROMPT - 200)}\n[…]\n\n${answer}` : text;
}

/** The last `{"accept": …, "reason": …}` object of the answer, or null. */
export function parseProposalVerdict(out: string): ProposalVerdict | null {
  const v = parseLast(out, "accept");
  return v && { accept: v.yes, reason: v.reason };
}

const dispatcher = (roles as Record<string, { model?: string; effort?: string }>)[CONV_JUDGE_ROLE];

/**
 * The call. The model and effort are given on the command line as well as by the role: a Pi
 * without the dispatcher's role file would otherwise run its default model, and the judge's cost
 * is meant to stay bounded.
 */
export function judgeArgv(pi: string[], subject: { id: string }, prompt: string): string[] {
  return [...pi, "--print", "--role", CONV_JUDGE_ROLE, "--name", `${JUDGE_SESSION_PREFIX}${subject.id}`,
    ...(dispatcher?.model ? ["--model", dispatcher.model] : []), ...(dispatcher?.effort ? ["--thinking", dispatcher.effort] : []),
    "--no-tools", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-mcp", "--", prompt];
}

interface PiOptions { pi: string[]; cwd: string; timeoutMs?: number }

// One call, run in the judge's folder so its sessions sit together; its verdict, or why none.
async function ask<V>(o: PiOptions, subject: { id: string }, prompt: string, timeout: number, parse: (out: string) => V | null): Promise<V> {
  await mkdir(o.cwd, { recursive: true });
  const argv = judgeArgv(o.pi, subject, prompt);
  const r = await run(argv[0], argv.slice(1), { cwd: o.cwd, timeout: o.timeoutMs ?? timeout });
  const v = r.code === 0 ? parse(r.stdout) : null;
  if (v) return v;
  throw new Error(r.code !== 0 ? `exit ${r.code}: ${(r.stderr || r.stdout).trim().split("\n").pop()?.slice(0, 160) ?? ""}` : `no JSON verdict in ${JSON.stringify(r.stdout.trim().slice(0, 120))}`);
}

/** The real judge of conditions: `pi` (or a test's stand-in). */
export function piJudge(o: PiOptions): Judge {
  return (q) => ask(o, q.card, judgePrompt(q), JUDGE_TIMEOUT_MS, parseVerdict);
}

/** The real judge of proposals, in sessions named judge-<proposal>. */
export function piProposalJudge(o: PiOptions): ProposalJudge {
  return (q) => ask(o, q.proposal, proposalPrompt(q), PROPOSAL_TIMEOUT_MS, parseProposalVerdict);
}
