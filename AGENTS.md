# AGENTS.md

For people and coding agents who work in herdr-factory: Herdr mods, a layout and skills for running agents. What the
pieces do, and how to install them, is in [README.md](README.md). Linux only (`flock`, `inotifywait`, `ss`).

## Build, test, check

Needs Node.js 22.12 or later with npm (22.18 for the tests and the type check), git and ripgrep; `watch.sh` also needs Bash 5
and `inotify-tools`, and the `mods/acp-view` tests that run the bridge on a terminal need util-linux `script`.

```sh
npm ci --ignore-scripts --include=dev   # root packages: Rolldown, amaro, tsrs and the types of Node and ws, pinned exactly
npm run build             # node build.mjs [name…]: mods/<name>/ to dist/mods/<name>/, all mods without a name
./watch.sh                # builds, then rebuilds the mod you save in (all mods for a save in shared/) and touches the links of those that changed, so Herdr reloads them
./install.sh              # packages when node_modules differs from the lockfile, build, then links dist/mods/<name>
npm run typecheck         # the type check; ./test.sh runs it too
node types/refresh.mjs    # after a Herdr update: writes types/ from the installed Herdr; then run the type check
```

- **Test**: `./test.sh` runs every test and the type check in groups at the same time, without Herdr (CI runs it on Node 22.18). It installs
  the root packages when they are missing or older than the lockfile, and the build and the install and watch scripts are among the tests. One file:
  `node --test mods/runs/test/install.test.mjs`. The tests of what `shared/` does are in the mods that use it, apart from
  `tests/shared/` (no duplicate code files; `ui-text` and `ui-elements` for `shared/ui/`) and `tests/build/shared.test.mjs` (two built mods share the runs). The explorer's run like any other, with no preload:
  `node --test mods/herdr-explorer/test/<file>`.
  `mods/acp-view` and the type check need the bridge's packages: `sh mods/acp-view/bridge/packages.sh`.
- `mods/acp-view`'s bridge tests (`test/world.mjs`) run the real bridge as a process in a temporary copy of `bridge/`, with the
  copy's own `node_modules` (links to safe packages, fakes of the adapter and the SDK): what stands in for the agent is a
  file replaced in the copy, never a flag in shipped code. `test/wire.golden.json` records what the bridge sends and takes;
  rewrite it by hand only when the wire is meant to change (`REWRITE_WIRE_GOLDEN_FROM_THIS_BRIDGE=yes node --test
  mods/acp-view/test/wire.test.mjs`, then read the diff), never for a refactor.
- A test that needs the repository works on a temporary copy of the checkout (`tests/checkout.mjs`), with `node_modules`
  symlinked and a fake `npm`. A test never writes the checkout's own `dist/`: where Herdr is linked to it, that would
  change the mods Herdr loads. It never touches the real Herdr home either: use a throwaway `HERDR_APP_HOME` and `HOME`.
- **Type check**: `npm run typecheck` (`typecheck.mjs`, with `tsrs`) checks only `.ts` files, not `hooks/`. Where a file
  runs decides what it may use, so there are four configs: `tsconfig.pure.json` (`logic/`, `contract.ts`: neither Herdr
  nor Node), `tsconfig.json` (`shared/` and the rest of a mod: Herdr's types), `tsconfig.views.json` (`main.ts`, `views/`:
  the same without strict null checks) and `tsconfig.node.json` (`helper/`, `bridge/`, `shared/testing/`: Node's types).
  The types of the packages the bridge imports are read from `mods/acp-view/bridge/node_modules`, so the type check stops
  and says so when they are missing. Imports name the `.ts` file, and only syntax that Node can strip is allowed, because
  the tests run the files as they are.
- **Herdr's types** are in `types/`, with the Herdr version they are of, as CI has no Herdr. Don't edit them: `node
  types/refresh.mjs` writes them. From `gpui-kit.d.ts` it keeps the modules `gpui-kit`, `gpui-base`, `websocket` and
  `gpui-shell`, and leaves out all others and the globals made of them (`process`); `herdr` is in `herdr.d.ts`. The build
  refuses `gpui-shell` too: it stays because Herdr's types name it, so an import of it passes the type check and fails the
  build.
- **Check**: where Herdr is installed, `herdr-app check dist/mods/<name>` loads and renders a built mod and checks its
  link rules. It runs `init()` for real, so it is not part of `./test.sh`. Run it on the build, not the source.

## The structure

What we are moving to (the target), and what holds today, which is below it.

```
shared/<topic>/     what two mods use, and contracts, by topic (runs, issues, acp, observatory, usage, ui, testing)
  ui/text.ts        pure, for logic/ too: ages, durations, counts, error texts, shell quoting, paths
  ui/elements.ts    draws with Herdr: buttons, choices, error lines, headings, a text field, Markdown; also tilde and browse
mods/<name>/
  mod.json, README.md, icons
  main.ts           opens, wires the parts together, handles keys
  views/            one file per page, panel or dialog, with its own state
  data/             reads and writes through Herdr, draws nothing
  logic/            pure rules: no Herdr, no Node
  helper/           Node programs, only in mods that need them
  bridge/           only in acp-view: its Node programs, built like helper/
  test/
dist/mods/<name>/   built, never edited
types/              Herdr's own types
```

- A small mod stays flat: `main.ts`, `link.ts` if it handles links, and maybe one more file.
- Herdr runs `main`, `views/`, `data/` and `logic/` in QuickJS, without Node. Only `helper/` and `bridge/` run in Node.
- A page gets the callbacks and data it needs, never the whole screen. `RunDetail` in `shared/runs/detail.ts` is
  the example. In `mods/factory` every page and dialog is a class in `views/`: `main.ts` builds it with one object
  (`Deps`, typed in its file), and it owns its state, scroll positions, keys and text fields, which the screen's one
  `Keyboard` (`views/ui.ts`) makes. `test/pages.test.mjs` fails when a view imports `main.ts` or takes the screen.
  In `mods/acp-view` the parts of the pane are classes in `views/` made the same way; `test/views.test.mjs` fails when
  one imports `main.ts`, names its class, or is handed the pane.
- Code moves to `shared/` when a second mod uses it, not before.
- `herdr` gets no wrapper: tests replace it at import.
- A type lives in the file that owns it, and isn't exported when only that file uses it. What a helper and a view exchange,
  or two mods use, is in `shared/<topic>/contract.ts`. There is no general `types.ts`.
- String unions instead of `enum`, `import type` for types, and a union with one type per kind for events. Strict null
  checks are on, except in `main.ts` and `views/`, where Herdr's `init()` would cause false errors.
- The four clones (`factory-side`, `factory-tabs`, `factory-worktree`, `factory-new-menu`) stay JavaScript and close to
  Herdr's originals.

In `mods/acp-view` the bridge talks to the agent only through `bridge/agent.ts` (types only). It has two
implementations, picked at the bridge's start by `bridge/agent-choice.ts` (the adapter unless `factory.json` says
`"acpViewAgent": "sdk"`). What only one of them needs is decided in it, or is an optional member of the interface that the
other doesn't have: `bridge.ts` never asks which runs, and a change for the SDK agent leaves the adapter's path, its timing
too, as it was. Of the SDK's side only `sdk-agent.ts` has state and calls the SDK; its other files are pure, and
`test/replay.test.mjs` compares both agents on `test/recordings/session.jsonl`, which `test/record-session.mjs` records
from a real, paid session (by hand only), with `test/recordings/resumed.json`, the same session as a resume reads it,
which `test/resume.test.mjs` resumes through both. `bridge/acp-agent.ts` and `bridge/commands.ts` are the adapter's side and the only source files of
`bridge/` that name ACP methods, JSON-RPC or the adapter's package; `bridge/sdk-*.ts` are the SDK's side, of which only
`sdk-questions.ts` (a question's choice) and `sdk-messages.ts` (the subagent of a call) write `_meta`, the fields the
view reads there, and the two sides don't import each other (`test/interface.test.mjs` searches the source files of
`bridge/`; it leaves out the manifests `package.json` and `package-lock.json`, installed packages and hidden files).
`shared/acp/contract.ts` writes down
the messages between bridge and view, as types only: one union per direction, `ToView` and `FromView`.

**Today**: `mods/runs` (`main.ts`, `views/`, `logic/`), `mods/subagents` (`main.ts`, `views/`, `data/`, `logic/`),
`mods/issues` (`main.ts`, `views/`, `logic/`: what the New space dialog offers; `helper/`: the connectors and their logins),
`mods/herdr-explorer` (`main.ts`, `link.ts`; `views/`: the tree, Find files, Search and the edit row, and what they share;
`data/`: listing, search, file operations, preview, the router;
`logic/`: Find files and Search's pure rules) and `mods/factory` (`main.ts`, `views/`, `data/`, `logic/`) are TypeScript in the target layout. So are `agent-observatory` and
`agent-usage` (`main.ts`, `helper/`), and the flat `port-forward` (`main.ts`, `link.ts`, `forward.ts`), `md-preview` and
`herdr-tui-prefix` (`main.ts`). So is `acp-view` (`main.ts`, `link.ts`; `views/`: the composer, the question form, the
code blocks, the transcript, the Sessions list, the controls under the message box, and what they share; `logic/`: the
transcript, the tool rows, questions, segments and slash commands; `data/`: what the pane keeps; `bridge/`: the Node
programs). The four clones
are flat JavaScript with a `main.js`. `shared/` is TypeScript:
`shared/runs/` (`contract.ts`: what `runs.ts` prints; `condition.ts`: what a run looks like now, without Herdr for `logic/` and exported by `state.ts` too; `machine.ts`, `state.ts`, `store.ts`,
`ui.ts`, `detail.ts`: the runs), `shared/observatory/contract.ts` and `shared/usage/contract.ts` (what the helpers of
`agent-observatory` and `agent-usage` write), `shared/issues/contract.ts` (what `issues.mjs` and `connections.mjs` of `mods/issues` print and write),
`shared/acp/` (`contract.ts`: the messages of `acp-view`'s bridge and view; `space.ts`), `shared/ui/` (`sidebar.ts`:
the sidebar's widths; `text.ts` and `elements.ts`: the small helpers of the views, which a mod takes from there instead of
writing its own; `text.ts` imports neither Herdr nor Node, and `tsconfig.pure.json` checks that) and `shared/testing/` (the
fakes of the tests). A file two mods use goes to `shared/`, and a mod imports it from there
(`../../shared/runs/store.ts`); never a copy in each mod: `tests/shared/duplicates.test.mjs` fails when two code files
under `mods/` or `shared/` have the same content. Files in `helper/` and `bridge/` don't import `shared/` at runtime: they
run unbundled, and their depth differs between `mods/` and `dist/mods/` (`import type` of a contract is fine, as it is
erased). All of `helper/` and `bridge/` is TypeScript. Later changes move the other mods to the target; until then add to their flat layout and don't half-move a
mod. `dist/mods/<name>/` and the build below are real already.

## The build

`build.mjs` bundles the entries of each mod, `main` and `link` (`.js` or `.ts`, not both of one), with Rolldown (JavaScript
API) into `main.js` and `link.js`, writes each `.ts` under `helper/` or `bridge/` as `.mjs` without its types, and copies the rest to the same path in `dist/mods/<name>/`. Herdr loads only JavaScript and refuses an import from outside a mod's folder, also through a
symlink; the bundle removes both limits. It also strips the types of a `.ts` file: an entry, or a chunk named after one, is `.js` in `dist/`.
`dist/` is ignored by git and never edited by hand.

- **Herdr provides** `herdr`, `gpui-kit`, `gpui-base` and `websocket`: they stay imports. Any other bare import (or a
  Node one such as `fs`) fails the build, and a test checks every built entry imports only these and its own folder.
- **Helpers and the bridge's files are never bundled.** `auth.mjs`, `issues.mjs`, `connections.mjs`, `usage.mjs` and `runs.mjs` each run their
  `main` when `import.meta.url` is the started file; merged into one file, all of them would think they were started.
- **A TypeScript helper or bridge file** (a `.ts` under `helper/` or `bridge/`, also in their subfolders) becomes one `.mjs`
  file of the same name. `amaro`, which Node itself strips types with, turns each type into blanks, so lines stay, and
  so do the comments but those inside a type, which are blanked with it; `module.stripTypeScriptTypes` isn't in Node
  22.12, and Rolldown's transform loses comments. Only its relative
  imports of `.ts` files of its own `helper/` or `bridge/` folder are renamed to `.mjs`, those of an `import()` only when
  it names the file in one literal. A runtime import of any other `.ts` file fails the build (`import type` is erased), as
  do a `.ts` and a `.mjs` of one name.
- **Helper paths stay** the same below `mods/<name>/` of Herdr's folder: other machines, maybe on an older version, call
  `mods/runs/helper/runs.mjs` there. `runbooks.ts` finds `skills/runbooks/` from `mods/` and, built, from `dist/mods/`.
- **Shared files.** A file of `shared/` is bundled into each mod that imports it, so every built mod has its own module
  instance of it, inlined in `main.js`, or a chunk named by its path from the repository when `main.js` and `link.js` both
  import it (`dist/mods/acp-view/shared/runs/machine.js`, from `machine.ts`). State that mods must
  share therefore lives on `globalThis` (`shared/runs/store.ts` does, under `Symbol.for("herdr-factory.runs.v1")`), not in a module.
  `shared/` itself is never built or linked.
- **One file.** A module that `main.js` and `link.js` both import (`shared/runs/machine.ts`,
  `herdr-explorer/data/router.ts`, `port-forward/forward.ts`) is one file in `dist` that both import, named after its
  source (`data/router.js` for the explorer): the router keeps state in it.
- **Copied** as they are, with their mode (a `.ts` of `helper/` or `bridge/` is written as `.mjs`, with its mode too): everything else below `mods/<name>/` (`mod.json`, icons, `helper/`, `brief/`,
  `hooks/`, `bin/`, `bridge/`, fonts and their licences, scripts). **Not copied**: tests, `jsconfig.json`, README files,
  `node_modules`, hidden files and folders, what Herdr writes (`gpui-kit.d.ts`, `*.error`), and `.ts` files outside
  `helper/`, `hooks/`, `bin/` and `bridge/`, which other programs run.
- **A rebuild is safe for what runs.** It never empties `dist/`, writes a file beside its place and renames it, leaves an
  unchanged file alone, and removes only what the last build wrote (`dist/manifest.json`), so a file whose source is gone
  goes, and `acp-view/bridge/node_modules`, `gpui-kit.d.ts` and `*.error` stay. A build that fails before the renames
  (a source error, an unknown import, a full disk while writing) changes no file in `dist/`. One that fails or is killed
  during the renames leaves whole files of two builds, and the manifest then lists the old and the new paths; the next
  build repairs it.
  One build runs at a time (`flock` on the repository folder).
- **Herdr writes its editor types** (`gpui-kit.d.ts`, and `jsconfig.json`) into the folder it is linked to, which is
  `dist/mods/<name>/` now, not `mods/<name>/`. A JavaScript mod's source folder keeps its tracked `jsconfig.json` but has no
  `gpui-kit.d.ts` on a clean clone: for types in an editor on it, copy
  `~/.config/herdr-app/gpui-kit.d.ts` there (git ignores it, and the type check leaves the copy out). `shared/` has its
  types from the root `tsconfig.json`. A TypeScript mod has no `jsconfig.json`: the type check reads its
  `main.ts` and `views/` with `tsconfig.views.json`.
- **The bridge's packages** of `acp-view` are installed at a start, in `dist/mods/acp-view/bridge/` (`packages.sh`: `node_modules` is a
  link into `.packages/`), when they aren't those of its lockfile; a build keeps them.
- `mods/factory-tabs/install.js` (the Factory button) finds the repository from the real path of its own link, `dist/mods/`
  or an old `mods/` one, and starts `install.sh` with Node found as `nodePath` does.
