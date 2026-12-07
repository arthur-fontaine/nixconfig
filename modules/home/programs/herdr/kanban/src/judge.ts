// The stateless judge (model.json judge, O6): the registry's only call to a model (R11). One
// decision per call: `pi --print` in the dispatcher's role (A23), in a fresh session named
// judge-<card>, with no tools, skills, context files nor history: the condition and the facts
// it needs, under 10k tokens, and a JSON answer. Anything else is an unmet condition.
import { mkdir } from "node:fs/promises";
import { CONV_JUDGE_ROLE } from "../../conventions/roles.js";
import roles from "../../conventions/roles.json" with { type: "json" };
import { run } from "./run.ts";
import type { Card } from "./types.ts";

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

/** The last `{"met": …, "reason": …}` object of the answer, or null. */
export function parseVerdict(out: string): Verdict | null {
  for (const m of [...out.matchAll(/\{[^{}]*\}/g)].reverse()) {
    try {
      const v = JSON.parse(m[0]);
      if (typeof v?.met === "boolean" && typeof v.reason === "string" && v.reason.trim()) {
        return { met: v.met, reason: v.reason.trim().replace(/\s+/g, " ").slice(0, MAX_REASON) };
      }
    } catch {}
  }
  return null;
}

const dispatcher = (roles as Record<string, { model?: string; effort?: string }>)[CONV_JUDGE_ROLE];

/**
 * The call. The model and effort are given on the command line as well as by the role: a Pi
 * without the dispatcher's role file would otherwise run its default model, and the judge's cost
 * is meant to stay bounded.
 */
export function judgeArgv(pi: string[], card: Card, prompt: string): string[] {
  return [...pi, "--print", "--role", CONV_JUDGE_ROLE, "--name", `${JUDGE_SESSION_PREFIX}${card.id}`,
    ...(dispatcher?.model ? ["--model", dispatcher.model] : []), ...(dispatcher?.effort ? ["--thinking", dispatcher.effort] : []),
    "--no-tools", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-mcp", "--", prompt];
}

/** The real judge: `pi` (or a test's stand-in), run in its own folder so its sessions sit together. */
export function piJudge(o: { pi: string[]; cwd: string; timeoutMs?: number }): Judge {
  return async (q) => {
    await mkdir(o.cwd, { recursive: true });
    const argv = judgeArgv(o.pi, q.card, judgePrompt(q));
    const r = await run(argv[0], argv.slice(1), { cwd: o.cwd, timeout: o.timeoutMs ?? JUDGE_TIMEOUT_MS });
    const v = r.code === 0 ? parseVerdict(r.stdout) : null;
    if (v) return v;
    const why = r.code !== 0 ? `exit ${r.code}: ${(r.stderr || r.stdout).trim().split("\n").pop()?.slice(0, 160) ?? ""}` : `no JSON verdict in ${JSON.stringify(r.stdout.trim().slice(0, 120))}`;
    throw new Error(why);
  };
}
