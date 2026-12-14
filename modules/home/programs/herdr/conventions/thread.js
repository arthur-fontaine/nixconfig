// A thread's name, folders and states (threads/model.json, A1).

// Its slug names its Pi session (pi --name), its hc terminal (hc run --name: 1-32 of a-z 0-9 -
// _) and its folder: lowercase words joined by dashes, cut at a dash to fit.
export const CONV_THREAD_SLUG_MAX = 32;
export const convIsThreadSlug = (s) => typeof s === "string" && s.length <= CONV_THREAD_SLUG_MAX && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
export function convThreadSlug(title) {
  const words = String(title ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  let slug = "";
  for (const w of words) {
    const next = slug ? `${slug}-${w}` : w;
    if (next.length > CONV_THREAD_SLUG_MAX) break;
    slug = next;
  }
  // One word longer than the limit: cut it rather than name nothing.
  return slug || (words[0] ?? "").slice(0, CONV_THREAD_SLUG_MAX) || "thread";
}

// Herdr's folders in the person's home. A thread without a project lives in threads/<slug>;
// one with a project, in a worktree of it.
export const convHerdrDir = (home) => `${String(home).replace(/\/+$/, "")}/.herdr`;
export const convDispatcherDir = (home) => `${convHerdrDir(home)}/dispatcher`;
// The dispatcher's session: a pane in its folder or under it (its mark is the paper plane).
export function convIsDispatcher(cwd, home) {
  const dir = convDispatcherDir(home), at = String(cwd ?? "").replace(/\/+$/, "");
  return Boolean(cwd) && (at === dir || at.startsWith(dir + "/"));
}
export const convThreadsDir = (home) => `${convHerdrDir(home)}/threads`;
export const convThreadDir = (home, slug) => `${convThreadsDir(home)}/${slug}`;
export const convWorktreesDir = (home) => `${convHerdrDir(home)}/worktrees`;

// A thread's states, as the registry stores them, and the sidebar section each shows under.
export const CONV_THREAD_STATES = Object.freeze(["backlog", "up-next", "running", "needs-you", "review", "done"]);
const CONV_THREAD_SECTIONS = { backlog: "backlog", "up-next": "up-next", running: "in-progress", "needs-you": "in-progress", review: "review", done: "done" };
export const convThreadSection = (state) => CONV_THREAD_SECTIONS[state] ?? null;
// Needs the person: a question of its own or a worker's it can't settle (thread.ask).
export const convThreadNeedsYou = (state) => state === "needs-you";
