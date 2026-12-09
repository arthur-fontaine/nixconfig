#!/usr/bin/env bash
# A mod's main.js as Herdr gets it, the one way default.nix, sandbox and check-mods all build it.
# Herdr refuses an import whose file resolves outside the mod's folder, so the files a mod
# imports are joined before its main.js.
#
#   bundle.sh convention=<file> ... shared=<file> ... module=<file> ... main=<file>
#                                                                (default.nix: store paths)
#     convention=  a herdr/conventions file (it imports nothing): its `export` dropped
#     shared=  a mods/_lib file: its `export` dropped, and its imports of ../../conventions/ (the
#              bundle joins those first)
#     module=  one of the mod's modules: `export` and its relative imports dropped
#     main=    the mod's main.js: its relative imports dropped
#   bundle.sh mod <mod> '<its mods.nix entry as JSON>'          (sandbox, check-mods: this checkout)
#
# Only single-line imports are dropped; check-mods refuses a bundle where one survives.
set -euo pipefail

if [ "${1:-}" = mod ]; then
  herdr=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  mod=${2:?bundle.sh mod <mod> <spec>} spec=${3:?bundle.sh mod <mod> <spec>}
  args=()
  while read -r f; do [ -z "$f" ] || args+=("convention=$herdr/conventions/$f"); done < <(jq -r '.conventions // [] | .[]' <<<"$spec")
  while read -r f; do [ -z "$f" ] || args+=("shared=$herdr/mods/_lib/$f"); done < <(jq -r '.shared // [] | .[]' <<<"$spec")
  while read -r f; do [ -z "$f" ] || args+=("module=$herdr/mods/$mod/$f"); done < <(jq -r '.modules // [] | .[]' <<<"$spec")
  exec bash "${BASH_SOURCE[0]}" ${args[@]+"${args[@]}"} "main=$herdr/mods/$mod/main.js"
fi

for arg in "$@"; do
  f=${arg#*=}
  case $arg in
    convention=*) sed 's/^export //' "$f" ;;
    shared=*) sed -e 's/^export //' -e '/^import .* from "\.\.\/\.\.\/conventions\//d' "$f" ;;
    module=*) sed -e 's/^export //' -e '/^import .* from "\.\.\{0,1\}\//d' "$f" ;;
    main=*) grep -v -E '^import .* from "(\./|\.\./)' "$f" ;;
    *) echo "bundle.sh: $arg isn't convention=, shared=, module= or main=<file>" >&2; exit 2 ;;
  esac
done
