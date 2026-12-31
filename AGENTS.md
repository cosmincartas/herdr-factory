# AGENTS.md

For people and coding agents who work in herdr-factory: Herdr mods, a layout and skills for running agents. What the
pieces do, and how to install them, is in [README.md](README.md). Linux only (`flock`, `inotifywait`, `ss`).

## Build, test, check

Needs Node.js 22.12 or later with npm (22.15 for the tests), git and ripgrep; `watch.sh` also needs `inotify-tools`, and the
`mods/acp-view` tests that run the bridge on a terminal need util-linux `script`.

```sh
npm ci --ignore-scripts --include=dev   # root packages: Rolldown, pinned exactly
npm run build             # node build.mjs [name…]: mods/<name>/ to dist/mods/<name>/, all mods without a name
./watch.sh                # builds, then rebuilds the mod you save in and touches its link, so Herdr reloads it
./install.sh              # packages when node_modules differs from the lockfile, build, then links dist/mods/<name>
```

- **Test**: `./test.sh` runs every test in groups at the same time, without Herdr (CI runs it on Node 22). It installs
  the root packages when they are missing or older than the lockfile, and the build and the install and watch scripts are among the tests. One file:
  `node --test mods/runs/test/install.test.mjs`. In `mods/herdr-explorer`:
  `node --import ./test/hooks.mjs --test test/<file>`.
  `mods/acp-view` needs its bridge's packages: `sh mods/acp-view/bridge/packages.sh`.
- `mods/acp-view`'s bridge tests (`test/world.mjs`) run the real bridge as a process in a temporary copy of `bridge/`, with the
  copy's own `node_modules` (links to safe packages, fakes of the adapter and the SDK): what stands in for the agent is a
  file replaced in the copy, never a flag in shipped code. `test/wire.golden.json` records what the bridge sends and takes;
  rewrite it by hand only when the wire is meant to change (`REWRITE_WIRE_GOLDEN_FROM_THIS_BRIDGE=yes node --test
  mods/acp-view/test/wire.test.mjs`, then read the diff), never for a refactor.
- A test that needs the repository works on a temporary copy of the checkout (`tests/checkout.mjs`), with `node_modules`
  symlinked and a fake `npm`. A test never writes the checkout's own `dist/`: where Herdr is linked to it, that would
  change the mods Herdr loads. It never touches the real Herdr home either: use a throwaway `HERDR_APP_HOME` and `HOME`.
- **Check**: where Herdr is installed, `herdr-app check dist/mods/<name>` loads and renders a built mod and checks its
  link rules. It runs `init()` for real, so it is not part of `./test.sh`. Run it on the build, not the source.

## The structure

What we are moving to (the target), and what holds today, which is below it.

```
shared/<topic>/     what two mods use, by topic (runs, issues, acp, ui, testing)
mods/<name>/
  mod.json, README.md, icons
  main.ts           opens, wires the parts together, handles keys
  views/            one file per page, panel or dialog, with its own state
  data/             reads and writes through Herdr, draws nothing
  logic/            pure rules: no Herdr, no Node
  helper/           Node programs, only in mods that need them
  test/
dist/mods/<name>/   built, never edited
types/              Herdr's own types
```

- A small mod stays flat: `main.ts` and maybe one more file.
- Herdr runs `main`, `views/`, `data/` and `logic/` in QuickJS, without Node. Only `helper/` runs in Node.
- A page gets the callbacks and data it needs, never the whole screen. `RunDetail` in `mods/factory/run-detail.js` is
  the example.
- Code moves to `shared/` when a second mod uses it, not before.
- `herdr` gets no wrapper: tests replace it at import.
- A type lives in the file that owns it, and isn't exported when only that file uses it. What a helper and a view exchange,
  or two mods use, is in `shared/<topic>/contract.ts`. There is no general `types.ts`.
- String unions instead of `enum`, `import type` for types, and a union with one type per kind for events. Strict null
  checks are on, except in `main.ts` and `views/`, where Herdr's `init()` would cause false errors.
- The four clones (`factory-side`, `factory-tabs`, `factory-worktree`, `factory-new-menu`) stay JavaScript and close to
  Herdr's originals.

In `mods/acp-view` the bridge talks to the agent only through `bridge/agent.mjs` (JSDoc, no code). `bridge/acp-agent.mjs` and
`bridge/commands.mjs` are the adapter's side and the only source files of `bridge/` that name ACP methods, JSON-RPC, `_meta` or
the adapter's package (`test/interface.test.mjs` searches the other source files of `bridge/`; it leaves out the manifests
`package.json` and `package-lock.json`, which name the package too, installed packages and hidden files).
`mods/acp-view/contract.js` writes down the messages between bridge and view; #60 makes it `shared/acp/contract.ts`.

**Today**: the mods are flat JavaScript with a `main.js` (and `link.js` in three), as the build expects. There is no
`shared/`, `types/` or TypeScript yet. A file two mods use is a copy in each, kept identical by
`mods/runs/test/copies.test.mjs`: change one, copy it to the others. Later changes move code to the target; until then
add to the flat layout and don't half-move a mod. `dist/mods/<name>/` and the build below are real already.

## The build

`build.mjs` bundles `main.js` and `link.js` of each mod with Rolldown (JavaScript API) and copies the rest to the same
path in `dist/mods/<name>/`. Herdr loads only JavaScript and refuses an import from outside a mod's folder, also through a
symlink; the bundle removes both limits. `dist/` is ignored by git and never edited by hand.

- **Herdr provides** `herdr`, `gpui-kit`, `gpui-base` and `websocket`: they stay imports. Any other bare import (or a
  Node one such as `fs`) fails the build, and a test checks every built entry imports only these and its own folder.
- **Helpers are never bundled.** `auth.mjs`, `issues.mjs`, `connections.mjs`, `usage.mjs` and `runs.mjs` each run their
  `main` when `import.meta.url` is the started file; merged into one file, all of them would think they were started.
- **Helper paths stay** the same below `mods/<name>/`: other machines, maybe on an older version, call
  `mods/runs/helper/runs.mjs` by that path. `runbooks.mjs` finds `skills/runbooks/` from `mods/` and from `dist/mods/`.
- **One copy.** A module that `main.js` and `link.js` both import (`acp-view/run-machine.js`,
  `herdr-explorer/router.js`, `port-forward/forward.js`) is one file in `dist` that both import, named after its source:
  `router.js` keeps state in it.
- **Copied** as they are, with their mode: everything else below `mods/<name>/` (`mod.json`, icons, `helper/`, `brief/`,
  `hooks/`, `bin/`, `bridge/`, fonts and their licences, scripts). **Not copied**: tests, `jsconfig.json`, README files,
  `node_modules`, hidden files and folders, and what Herdr writes (`gpui-kit.d.ts`, `*.error`).
- **A rebuild is safe for what runs.** It never empties `dist/`, writes a file beside its place and renames it, leaves an
  unchanged file alone, and removes only what the last build wrote (`dist/manifest.json`), so a file whose source is gone
  goes, and `acp-view/bridge/node_modules`, `gpui-kit.d.ts` and `*.error` stay. A build that fails before the renames
  (a source error, an unknown import, a full disk while writing) changes no file in `dist/`. One that fails or is killed
  during the renames leaves whole files of two builds, and the manifest then lists the old and the new paths; the next
  build repairs it.
  One build runs at a time (`flock` on the repository folder).
- **Herdr writes its editor types** (`gpui-kit.d.ts`, and `jsconfig.json`) into the folder it is linked to, which is
  `dist/mods/<name>/` now, not `mods/<name>/`. A source folder keeps its tracked `jsconfig.json` but has no `gpui-kit.d.ts` on a clean
  clone: for types in an editor, copy `~/.config/herdr-app/gpui-kit.d.ts` there (git ignores it), until `types/` exists.
- **The bridge's packages** of `acp-view` are installed at a start, in `dist/mods/acp-view/bridge/` (`packages.sh`: `node_modules` is a
  link into `.packages/`), when they aren't those of its lockfile; a build keeps them.
- `mods/factory-tabs/install.js` (the Factory button) finds the repository from the real path of its own link, `dist/mods/`
  or an old `mods/` one, and starts `install.sh` with Node found as `nodePath` does.
