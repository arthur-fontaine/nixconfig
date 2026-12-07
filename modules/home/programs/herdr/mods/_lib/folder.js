// A folder's label (A15, F9): the shortest end of its path that no other shown folder shares,
// so one monorepo reads "monorepo" and two read "kraaft/monorepo" and "ddd-ts/monorepo". Never
// an abbreviation. Pure; nix joins it into nix-sidebar (no imports, `folder` prefix).

const folderNorm = (p) => "/" + String(p ?? "").split("/").filter(Boolean).join("/");
const folderParts = (p) => String(p).split("/").filter(Boolean);

// path -> label, for every path given. Paths that collide take one more parent folder each
// round, until none does; the same folder twice is one folder, with one label.
export function folderLabels(paths) {
  const uniq = [...new Set(paths.map(folderNorm))];
  const parts = new Map(uniq.map((p) => [p, folderParts(p)]));
  const depth = new Map(uniq.map((p) => [p, 1]));
  const label = (p) => (parts.get(p).length ? parts.get(p).slice(-depth.get(p)).join("/") : "/");
  for (let changed = true; changed;) {
    changed = false;
    const seen = new Map();
    for (const p of uniq) seen.set(label(p), [...(seen.get(label(p)) ?? []), p]);
    for (const group of seen.values()) {
      if (group.length < 2) continue;
      for (const p of group) if (depth.get(p) < parts.get(p).length) { depth.set(p, depth.get(p) + 1); changed = true; }
    }
  }
  return new Map(paths.map((p) => [p, label(folderNorm(p))]));
}

// A repo's own folder from its common git dir: `repo/.git`, `repo.git`, or a bare `repo/.bare`.
export function folderRepoRoot(common) {
  const dir = folderNorm(common);
  const last = dir.slice(dir.lastIndexOf("/") + 1);
  if (last.startsWith(".")) return dir.slice(0, dir.lastIndexOf("/")) || "/";
  return dir.replace(/\.git$/, "");
}

// The folder a session is labelled by: its repo's (whichever worktree it is in), else its own.
export const folderOf = ({ cwd, common }) => (common ? folderRepoRoot(common) : folderNorm(cwd));
