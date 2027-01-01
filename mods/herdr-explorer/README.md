# herdr-explorer

A keyboard-driven file explorer for [Herdr](https://herdr.dev). It opens files in Neovim,
Helix (25.07+) or evil-helix.

- The tree is rooted at the git checkout (else the folder) of the terminal you last focused,
  and remembers each project's open folders.
- Files open in the current tab. The explorer prefers the paired editor, then the last
  focused editor, then any Neovim or Helix pane. If none is open, it starts Neovim to the right.
- Git status marks (`M` `A` `D` `U`), a dot on folders with changes, live updates through
  a folder watch (local) or a 10 s refresh (remote spaces).
- Laid out like Orca's Files pane: a toolbar (folder name, Collapse All, Refresh, and a `…` menu
  with Show Dotfiles), a **Names | Contents** switch, then the tree. Hover the folder name to see
  which editor pane files open in.
- **Find files** (`/`, Names): fuzzy match on file names over the whole checkout, like Orca's; the
  matches show as a tree of their folders (`h`/`l` fold them). It uses
  `rg --files` (`.gitignore` respected, hidden files included, `.git` left out), falling back to `find`.
- **Search** (`?`, Contents): file contents through ripgrep, like Orca's search. Results are grouped by file
  and open in the editor at the matching line and column. It has match case, whole word, regex,
  files to include and files to exclude (comma-separated globs), and stops at 2,000 matches.
- Drag a row onto a terminal to paste its path.
- **Markdown preview**: `.md`, `.markdown` and `.mdx` rows have an eye at their right end; click it
  (or press `p`) to show the file rendered in an `md-preview` pane to the right, which reloads as the
  file changes. One preview per tab: previewing another file switches it. See `mods/md-preview`.
- **New, rename, delete** (`a`, `r`, `d`): the name is typed in the tree, like Orca's and VS Code's;
  a delete asks first and goes to the Trash. See [File operations](#file-operations).

## How it reaches the editor

The explorer writes the path to `$XDG_RUNTIME_DIR/herdr-explorer/<terminal id>` and
presses F12. The editor runs `herdr-explorer take` to print the path and delete the queue file.
If the file remains queued, the explorer retries with Esc followed by F12.

In the other direction, `herdr-explorer reveal <file>` selects the file in the explorer,
moves focus there and pairs the sending editor with the explorer in that tab.

## Install

herdr-factory's `install.sh` (at the repo root) builds this folder into `dist/mods/herdr-explorer`, and links that to
`~/.config/herdr-app/mods/herdr-explorer` and its `bin/herdr-explorer` to `~/.local/bin`
(the editor must find it on `PATH`).

`mod.json` has `"place": "none"`, so Herdr doesn't dock it anywhere by itself. The
`herdr-factory` layout puts it in the side panel's Files slot, in place of Herdr's `files` mod:
the `files` block under `panel-body` has `"content": { "mod": "herdr-explorer" }`. Keep the
id `files`, so the tab bar's **Files** button still opens it.

Herdr doesn't see edits inside a symlinked folder: keep the repo's `watch.sh` running (it rebuilds, then touches the link),
or run `npm run build` and `touch -h ~/.config/herdr-app/mods/herdr-explorer` after a change.

### Neovim

For existing panes, bind F12 in normal, insert and visual modes to run `herdr-explorer take`.
Open the returned path and use `setcursorcharpos()` for an optional `:line` or `:line:column`
suffix. Lines and character columns start at 1. Bind `Space e` to run `herdr-explorer reveal`
with the current buffer's absolute path. New panes receive the location on the command line.

### Helix

Add to `~/.config/helix/config.toml`

```toml
[keys.normal]
# herdr-explorer presses this to open a file; keep it.
F12 = ":open %sh{herdr-explorer take}"

[keys.normal.space]
# Show the current file in the explorer.
e = ":sh herdr-explorer reveal %{buffer_name}"

# Optional: open straight from insert and select mode too. Without these, the
# explorer notices F12 did nothing and presses Esc, F12 (~250 ms slower).
[keys.insert]
F12 = ["normal_mode", ":open %sh{herdr-explorer take}"]

[keys.select]
F12 = ["normal_mode", ":open %sh{herdr-explorer take}"]
```

## Optional Herdr shortcuts

To toggle explorer focus, add this binding in `~/.config/herdr-app/keys.json`

```json
{ "global": { "alt-e": "herdr-explorer.toggle-focus" },
  "terminal": { "alt-e": "herdr-explorer.toggle-focus" } }
```

If a file doesn't open, the explorer says so after 5 s; that means the F12 binding is missing.

To open the panel on Find files or Search from anywhere (a terminal, or a Helix key such as
`":sh herdr-explorer search %{selection}"`):

```sh
herdr-explorer find [TEXT]     # shows herdr-factory's side panel, starts Find files
herdr-explorer search [TEXT]   # same, on Search
```

Both return at once: they leave the request in `$XDG_RUNTIME_DIR/herdr-explorer/command` and
wake the explorer, which reads it when the panel's mod starts (a request more than 5 s old is
ignored, so a leftover cannot resurface, and one already applied is not applied again on restart).

Herdr keys can start them too, while the panel is shown (`keys.json` actions only reach shown mods):
`"herdr-explorer.find-files"`, `"herdr-explorer.search"`.

## Ctrl+click a path in a terminal

`link.ts` takes Herdr's Ctrl+clicks on file paths in terminals (compiler errors, `rg` output, an
agent's `src/foo.rs:42:7`) and opens them in that tab's editor the same way the explorer does, at
the line and column when the path has them. With no editor in the tab, a new Neovim pane opens beside
the clicked terminal. Folders, pictures, PDFs, media, archives and binaries, and remote paths, go
to Herdr's usual opener. `mod.json` declares the link rule; Herdr then adds
`"link_handlers": ["herdr-explorer"]` to the layout's root (remove it there to turn this off).

The chosen editor (paired, else last focused, else any in the tab) is kept in the mod's
`localStorage`, so clicks and the explorer agree on it.

## Keys (explorer focused)

| Key | Action |
|---|---|
| `j` `k` / arrows | Move |
| `l` / `→` | Expand folder, or open file in the editor and focus it |
| `h` / `←` | Collapse folder, or go to its parent |
| `enter` | Toggle folder, or open file in the editor and focus it |
| `o` | Open file in the editor, keep the explorer focused |
| `p` | Markdown file: show it rendered in the tab's preview pane (as the row's eye does) |
| `gg` / `ge` (also `G`), `ctrl-d` / `ctrl-u` | Top / end, half page |
| `gw` | Jump: label the rows on screen, type a label to move there (like Helix's `gw`) |
| `.` | Show or hide dotfiles |
| `a` | New file in the selected folder (or beside the selected file); end the name with `/` for a folder |
| `r` | Rename the selected file or folder |
| `d` | Delete the selected file or folder (asks first; to the Trash) |
| `R` | Refresh |
| `/` | Find files |
| `?` | Search file contents |
| `esc` / `q` | Back to the paired editor |

In Find files and Search, letters type into the box and these keys work while typing:

| Key | Action |
|---|---|
| `↑` `↓`, `ctrl-p` `ctrl-n` | Choose a result |
| `enter` | Open in the editor and focus it (on a Search file row: fold it) |
| `shift-enter` | Open in the editor, keep the explorer focused |
| `alt-c` / `alt-w` / `alt-r` | Search: match case / whole word / regex |
| `esc` | Find files: clear it. Search: back to the tree |

With the keyboard on a results list (not the box), `j` `k`, `gg` / `ge` and `enter` / `l` / `o` work as in the tree,
and `gw` labels the Find files rows (not Search results, whose rows vary in height).

## File operations

`a`, `r` and `d` work on the tree (not on Find files or Search results), through `data/fileops.ts`, which
runs `sh` through `exec`, so they work on remote spaces too.

- **New** (`a`): a name row opens at the top of the selected folder (opening it), or of the selected
  file's folder; with no row selected, at the root. `a/b/c.ts` makes the missing folders on the way;
  a trailing `/` makes a folder. A new file opens in the editor, the way `l` opens one.
- **Rename** (`r`): the row turns into its name, with the part before the extension selected. A path
  such as `../` is refused, but `sub/name` moves the entry into `sub` (made if missing). An open
  folder keeps its open subfolders. Only the case may change (`readme.md` → `README.md`).
- In both, `enter` applies and `esc` cancels, as does clicking elsewhere. Nothing is replaced: a name
  that is taken keeps the row open with the reason below the tree.
- **Delete** (`d`): Herdr's confirm dialog asks first (`enter` confirms, `esc` cancels). It goes to
  the Trash with macOS's `trash` (macOS 14+, else a `trash` on `PATH`), or `gio trash` or
  `trash-put` on Linux. With none of them on that machine, the dialog says the delete is for good
  and `rm -rf` is used.

Helix keeps a renamed or deleted file's buffer under the old path.

## Settings

At the top of `data/router.ts`:

- `EDITORS`: program keys for existing editor panes (`hx` and `nvim`).
- `OPEN_KEY`: the key pressed to open (`f12`). Change it here and in the editor if F12 is taken.
- `FALLBACK_AFTER`: `hc keys` takes ~32 ms per key, so the key goes alone first; if the editor hasn't
  taken the file after this many ms (a picker or prompt is open), `esc` and the key follow.
- `EDITOR_ARGV`: what a new editor pane runs. Use `["hx"]` to default to Helix.

## Development

`main.ts` is the view, `views/` its parts (the tree, Find files, Search, the edit row) and `link.ts` the link
handler; `data/` reads and writes through Herdr, and `logic/` holds the pure rules of Find files and Search. The
build makes `main.js`, `link.js` and `data/router.js`, which both import.

The tests are Node's test runner, with `herdr`, `gpui-kit` and `gpui-base` mapped to the fakes in
`shared/testing/`, so the real `Explorer` runs in Node (render included). Node 22.18 or later is
needed, with the repository's packages (`npm ci --ignore-scripts --include=dev`), and `herdr-app`
must be on `PATH` for the budget runs. From the repository root:

```sh
node --test 'mods/herdr-explorer/test/*.test.mjs'    # unit tests; or one file
npm run typecheck                                    # the type check
sh mods/herdr-explorer/test/budget.sh tree-50        # render budget
```

`test/budget.sh SCENARIO` bundles `test/budget/SCENARIO.js` with the mod into a temp folder; the
scenario subclasses `Explorer`, seeds state, and `herdr-app check` loads it. Exit 1 with
`interrupted` means the seeded work is over the host's budget.

## Limits

- Remote spaces are untested. An editor on another machine needs `herdr-explorer` on that
  machine's `PATH` to receive files, and can't reveal (Herdr's folder watch is local only).
- Up to 500 entries per folder and 5,000 rows in the tree. The tree and Find files build only the
  rows on screen, so a long list scrolls smoothly.
- Find files lists up to 50,000 files and shows the best 200 matches.
- No copy, cut and paste, drag to move, multi-select, undo, or a right-click menu for file operations yet; no replace in Search.
