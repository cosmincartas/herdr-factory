# herdr-factory

My Herdr setup: a layout for running Claude Code agents, including ACP sessions
that coordinate sub-agents with `hc`, and the mods it uses. The layout is
Herdr's `main` layout plus:

- **Claude (ACP)** in the tab bar's + menu: a new tab holding only the rich
  ACP pane (`acp-view`). Its bridge runs in an hc terminal with no pane, so the
  session has an hc address (`hc run` sub-agents, `hc wait --children`, notes)
  without a terminal pane next to it.
- An agents list that shows those detached ACP sessions under their tab, with
  their sub-agents nested. They start unfolded only for the space you are in;
  your own folds are kept, and one that needs you always shows.
- A keyboard-driven file explorer in the side panel's Files slot that opens
  files in Helix and creates, renames and deletes files (`herdr-explorer`), and
  Ctrl+click on terminal paths into Helix.
- A Markdown preview pane: the eye on a `.md` row in the explorer (or `p`) shows the
  file rendered beside the terminals, live as it changes (`md-preview`).
- Ctrl+click on a `localhost` URL with a port in a terminal on an SSH machine
  forwards that port to this computer and opens the page in the browser
  (`port-forward`). The **Port forwards** command-palette entry (search
  "ssh tunnel ports") opens a dialog that adds, lists and stops forwards.
- A start-point picker in the New worktree dialog (`factory-worktree`).
- A tmux-style `Ctrl+B` prefix (`herdr-tui-prefix`).
- **Agent Usage** in the command palette: Claude, Codex and Copilot plan
  limits used and when they reset (`agent-usage`).
- **Subagents** in the command palette: the `hc run` templates herdr-core offers,
  with their model, effort and how many are running; add one or change its
  harness, model, reasoning and instructions (`subagents`).
- **New space…** in the sidebar, the + menu and the command palette (`issues`): a repository on this computer
  or another machine, as a new worktree, an existing branch or the folder itself, with a terminal, an agent or
  Claude (ACP). Its **From an issue…** button opens the Factory on the current space's project.
- **Factory runs** (`runs`, `skills/runbooks/`): agents work through an issue by a runbook, in a worktree of its own.
  In the sidebar, a run's space shows its stages and whether it asks you something. A strip above its
  terminals shows the title and the stages, and the question with an **Answer** button that opens its terminal while the
  Run tab isn't open; its **Run** and **Issue** tabs beside Files and Changes show the rest, each thing once. **Hand to the factory…**, above Changes and in a
  space's menu, has agents go on from what you committed there, with a goal you write. With an approval gate on, a
  run stops with its specs, implementation plan or fix path until you **Review** it: approve, or comment.
- **Factory**, in front of Files and Changes: a screen over the whole window with your projects, each a
  repository and the GitHub and Jira places its issues come from, and a Dashboard with
  every factory run: what needs you, what works and what ended, with filters, a search and each run's
  details. Its **Configuration** page switches the approval gates. A project's **Issues** tab lists its open GitHub and Jira issues (connected with OAuth, or
  Jira with an API token) in one list, with filters, details and keys; **Start work…** on one starts a factory
  run from the project's root workspace, from its default branch or one you pick, with agents working by a
  runbook. **Hunt for bugs…** does so without an issue: you only pick the branch. The X or Escape closes it (`factory`; see [its README](mods/factory/README.md)).

## Contents

| Path | What it is |
|---|---|
| `layouts/herdr-factory.json` | The window, a clone of Herdr 0.1.20's `main` (tabs joined to one sheet with the panes, `sheet-pane` headers): sidebar (spaces, agents), tab bar with the panel's toggles, the run strip (in a space with a factory run; Settings > Look, Run stages, moves it to the Run tab), panes, and the panel: Files, Changes, and Run and Issue in a space with a factory run |
| `layouts/herdr-factory.svg` | Its preview in Herdr's settings |
| `themes/saffron-nightfall.json` | Rex's Saffron Nightfall theme, from [iTerm2-Color-Schemes](https://github.com/mbadolato/iTerm2-Color-Schemes); pick it in Herdr's theme picker |
| `mods/factory/` | The Factory screen, over the whole window: a Dashboard of every factory run, and projects with a root workspace, issue sources and their open issues; see its README |
| `mods/factory-tabs/` | Clone of Herdr's `sheet-tabs`: + opens `factory-new-menu`; the **Factory** button opens `factory`; offers Run and Issue and shows the run strip in a space with a factory run, and the hand-over band above Changes in one without; also keeps the factory runs up to date for the other mods (`shared/runs/store.ts`) |
| `mods/factory-side/` | Clone of Herdr's `sheet-side` (sidebar top, spaces, agents, footer): a space's worktree items open `factory-worktree`; spaces show their factory run's stages (from `shared/runs/`, as `factory-tabs`); New space and a machine's + open the New space dialog; the agents list also shows detached ACP bridges (`acp-view.tab` label) |
| `mods/factory-new-menu/` | Clone of `new-menu`: adds **Claude (ACP)**; New space opens the New space dialog, New and Open worktree open `factory-worktree` |
| `mods/factory-worktree/` | Clone of `worktree`: New worktree picks the branch it starts from, or checks out an existing one; see its README |
| `mods/acp-view/` | Claude Code over ACP, drawn natively; see its README |
| `mods/herdr-explorer/` | File explorer and Ctrl+click handler that open files in Helix; see its README |
| `mods/md-preview/` | Markdown preview pane, opened from the explorer; see its README |
| `mods/herdr-tui-prefix/` | `Ctrl+B` prefix popup, tmux-style; see its README |
| `mods/agent-usage/` | **Agent Usage** window: plan limits for Claude, Codex and Copilot; see its README |
| `mods/subagents/` | **Subagents** window: lists, adds and edits the templates `hc run` can start; see its README |
| `mods/issues/` | **New space** dialog, and the issue connectors of the Factory: OAuth logins, one issue format for GitHub and Jira; see its README |
| `mods/runs/` | The run strip, the Run and Issue tabs, the **Past runs** dialog, the **Hand to the factory** window, and the helper that starts an orchestrator on an issue or a goal; see its README |
| `skills/runbooks/` | What the agents do per scenario: bug, feature, docs, investigate, hunt; also the `runbooks` skill, for the same work without the Factory; see its README |
| `mods/port-forward/` | Ctrl+click forwards a remote `localhost` port and opens the page; **Port forwards** dialog adds, lists and stops forwards |
| `shared/` | The code that more than one mod uses (the runs, the ACP space, the sidebar, the fakes of the tests), and the types of what a mod's helper writes for its view; the build bundles it into each mod that imports it, and it is never linked itself |
| `build.mjs`, `dist/` | The build: each mod of `mods/` goes to `dist/mods/<name>/`, which Herdr runs; git ignores `dist/`. See [AGENTS.md](AGENTS.md), which also has the structure of the code |

The `factory-*` mods are clones of Herdr's shipped mods (`cloned_from` in
each `mod.json` gives the version). Herdr never updates clones: after a Herdr
update, compare them with `~/.config/herdr-app/mods/<name>/`.

## Install

```sh
./install.sh
```

It needs Node.js 22.12 or later with npm. It installs the packages of the build (Rolldown) when they aren't what the lockfile says, builds
every mod into `dist/mods/<name>/`, and links each layout file, theme file and built mod folder into
`~/.config/herdr-app` (`HERDR_APP_HOME` picks another), so Herdr runs the built mods in `dist/`, not the files in
`mods/`. It also links `herdr-explorer`'s Helix helper (from `dist/` too) into `~/.local/bin`, and the `runbooks`
skill into `~/.agents/skills`, and that link into `~/.claude/skills`. Anything it replaces that isn't a link is moved to
`~/.config/herdr-app/.pre-herdr-factory/<time>/`. If the build or the packages fail, it says why on stderr, exits with an
error, and changes no link and nothing in `dist/`, except a build interrupted while it puts the files in place; the next one repairs that. On a machine linked to `mods/` (before the build existed) it moves the
links to `dist/mods/`.

### On more than one machine

Install it on each machine that should run or show factory runs, at the same version, and connect them with
`hc machine add`. Each then shows the other's projects and runs, can add and change its projects and start work there, and opens
Claude (ACP) in a space of the other one with Claude running there: see [mods/acp-view](mods/acp-view/README.md) and
[mods/runs/README.md](mods/runs/README.md#runs-on-another-machine).

### Update

```sh
git pull && ./install.sh
```

A pull alone no longer updates the mods: Herdr runs `dist/`, which `install.sh` (or `./watch.sh`) builds, and a new mod
is only linked by `install.sh`. (On a machine whose links still lead to `mods/`, most mods don't load, as a TypeScript mod has no `main.js`
there and most clones import from `shared/`, until `./install.sh` has moved the links.) As after any change to a mod, new panes and tabs load the new build; open ones
need a restart, or `touch -h` on the mod's link (see Edit). When the Factory's or New space's mod isn't linked, their
buttons say so and offer to run `install.sh`, after naming what it would replace; they find Node.js through your login
shell if Herdr's own `PATH` has none. `./install.sh --dry-run` prints that without changing anything: no packages, no
build, no link.

### Edit

Edit the sources in `mods/<name>/`, never `dist/`. Herdr reloads a mod or layout when it sees a change in its own
folder, and a change inside a symlinked folder doesn't reach it. While editing, keep this running; it builds first, then
on every save rebuilds that mod and touches its link when what Herdr runs changed (saving a README, a test or a comment
touches nothing). A save in `shared/` rebuilds every mod and touches the links of the mods that use that file. A source error is printed, the last build stays, and the next good save builds:

```sh
./watch.sh        # needs Bash 5 and inotify-tools
```

Without it, new panes and tabs load the new code but open ones don't; after `npm run build`,
`touch -h ~/.config/herdr-app/mods/<name>` reloads one by hand.

Some mods also need setup outside this repo:

- `herdr-explorer`: Helix keys in `~/.config/helix/config.toml` (F12 to open,
  `space e` to reveal) and optionally `alt-e` in `keys.json`; see its README.
- `herdr-tui-prefix`: the `ctrl-b` bindings in `~/.config/herdr-app/keys.json`;
  see its README.
- `issues`: Node.js, and per provider an OAuth app of your own (GitHub also works through `gh`, Jira also with an API
  token); see its README.
- `issues`, for a key: `ctrl-shift-n` still makes a space at once. To open the New space dialog with it, set
  `"ctrl-shift-n": "mod.open:issues"` under `global` in `~/.config/herdr-app/keys.json`.
- `runs`: the `shepherd` skill and its roles in `hc templates`; see its README.
- `port-forward`: an SSH machine from `hc machine ls` with key or agent
  authentication and a known host key, plus Linux `ss` and `xdg-open`.

`acp-view` needs:

- Node.js with npm; at a start the bridge's packages are installed in `dist/mods/acp-view/bridge` (`npm ci`) when they aren't
  those of its `package-lock.json`. A build keeps those packages, but the first ACP session after the move to `dist/` installs
  them again there (it needs the network, and takes a while).
- In a space of another machine: this repository installed on both, and an SSH machine as for `port-forward`.
- Its Claude Code `SessionStart` hook in `~/.claude/settings.json`, which marks
  sessions that are open in a terminal:

  ```json
  { "type": "command", "command": "~/.config/herdr-app/mods/acp-view/hooks/session-start.sh" }
  ```

## Tests

```sh
./test.sh
```

It runs every test and the type check, without Herdr, and needs Node.js 22.18 or later with npm, git, ripgrep, `flock` (util-linux) and `inotify-tools` (the watch test is skipped without them). It includes
the build, which runs on a temporary copy of the checkout, so it never writes your `dist/`. GitHub runs it on every pull
request and on `main`.

## Known gaps

- `acp-view` draws ```` ```html ```` blocks with Herdr's native HTML text:
  headings, paragraphs, links, tables, lists, quotes and inline code, no CSS or
  scripts (**Open** shows the real page in the browser). Bold and italic don't
  show, in HTML or Markdown alike.

- Herdr's own agent count, tab and space status dots, and agent sounds don't
  see detached ACP sessions (`acp-view` shows its own notifications).
- `ctrl-shift-a` ACP panes still start a bridge with a terminal pane, as in
  Herdr's `main` layout.
- Right-clicking a pane still opens Herdr's own `menu` (the `pane` mod opens
  it); it has no worktree items, so nothing is lost.
- `port-forward` forwards only when you Ctrl+click a loopback URL or add one in
  the dialog; it doesn't watch terminals or remote machines for new ports or
  URLs.
- Machines added with `--via` (no SSH target) can't be forwarded; only SSH
  machines can.
- A forward outlives the Herdr window: it stops from the dialog or when its
  `ssh` exits, whichever comes first.
- A forward whose `ssh` exits, for example after a network drop, is not
  restarted; the next Ctrl+click or dialog add starts a new one.
