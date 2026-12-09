// How Pi keeps and names its sessions: the folder per cwd, the terminal title, the sessions a
// resume list leaves out, and the one pass that reads a folder's files.

// The old orchestrators' tabs and sessions, both scopes: "<worktree>-orchestrator",
// "<repo>-project-orchestrator", and "Orchestrator" from before they were named. No Herdr code
// starts one any more (E25), but their sessions hold weeks of context and resuming one would
// launch a Pi without its role: they stay out of the resume lists.
export const CONV_ORCHESTRATOR_RE = /^Orchestrator$|-(project-)?orchestrator$/;

// The sessions the + popover leaves out of its resume list: the old orchestrators'. A close can't call
// those resumable.
export const convSessionHidden = (name) => CONV_ORCHESTRATOR_RE.test(name ?? "");

// Pi's folder for a cwd's sessions: "/Users/a/x" → "--Users-a-x--", with or without a final slash.
export const convSessionDirName = (path) => `--${String(path).replace(/^\/+|\/+$/g, "").replaceAll("/", "-")}--`;

// Pi titles its terminal "π - <session name> - <folder>", or "π - <folder>" before it has one.
export function convParseTitle(title) {
  const m = /^π - (.*)$/.exec(title ?? "");
  if (!m) return null;
  const parts = m[1].split(" - ");
  return parts.length >= 2 ? { name: parts.slice(0, -1).join(" - "), folder: parts.at(-1) } : { name: null, folder: parts[0] };
}

// One pass over a folder's session files (they reach 50 MB, so a mod never reads them): per file,
// its message count, its last session_info name and its first real user message.
export const CONV_SESSION_AWK = String.raw`function out() { if (f != "") printf "%s\t%d\t%s\t%s\n", f, n, name, first }
FNR == 1 { out(); f = FILENAME; n = 0; name = ""; first = "" }
/"type":"message"/ { n++ }
/"type":"session_info"/ { if (match($0, /"name":"[^"]*"/)) name = substr($0, RSTART + 8, RLENGTH - 9) }
first == "" && /"role":"user","content":/ {
  if (match($0, /"role":"user","content":(\[\{"type":"text","text":)?"[^"]*/)) {
    s = substr($0, RSTART, RLENGTH); sub(/^.*"/, "", s)
    if (s !~ /^<command-/ && s !~ /^<local-command/) first = substr(s, 1, 120)
  }
}
END { out() }`;
