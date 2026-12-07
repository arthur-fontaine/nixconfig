# Herdr's conventions

Pure rules every part of Herdr's layer shares: the mods (joined into a bundle by mods.nix's
`conventions` list), the registry (kanban/, later threads/) and the scripts. Each file
imports nothing (check-deps, R4), so it runs the same in a mod, in Node and in a test, and every
top-level name carries a `conv`/`CONV_` prefix, exported or not, since a bundle puts every
file in one scope (tests/prefix.test.js).

- `roles.js`: the role each actor runs Pi in. `roles.json` is model.json's roles, which
  `tests/roles.test.js` holds herdr/roles/*.md to.
- `thread.js`: a thread's name, its folders, and its states.
