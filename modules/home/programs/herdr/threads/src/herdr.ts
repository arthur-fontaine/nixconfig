// Herdr's spaces as `herdr-app ls` lists them, and the attachments a thread's brief names.
import { run } from "./run.ts";
import type { Card } from "./types.ts";

export interface LsTerminal { terminal: string; status: string | null; app: string | null }
export interface LsTab { id: string; name: string; terminals: LsTerminal[] }
export interface LsSpace { id: string; name: string; folder: string; machine: string | null; tabs: LsTab[] }

const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

// Absolute paths, so the thread (and the workers it hands them to) can open them.
export function attachedText(card: Card): string {
  const files = card.attachments ?? [];
  if (!files.length) return "";
  return `\nThe person attached ${files.length === 1 ? "a file" : `${files.length} files`} (open ${files.length === 1 ? "it" : "them"} to see what they show):\n${files
    .map((a) => `- ${a.path} (${[a.mime, sizeText(a.size)].filter(Boolean).join(", ")})`).join("\n")}\n`;
}

export interface Herdr {
  ls(): Promise<LsSpace[] | null>;
}

const json = (s: string) => { try { return JSON.parse(s); } catch { return null; } };

export const herdr: Herdr = {
  async ls() {
    const r = await run("herdr-app", ["ls"], { timeout: 10_000 });
    return r.code === 0 ? json(r.stdout)?.spaces ?? null : null;
  },
};
