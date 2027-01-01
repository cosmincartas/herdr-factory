# herdr-tui-prefix

A Herdr mod that gives Herdr a tmux-style `Ctrl+B` prefix. Press `Ctrl+B`, then one key.
A popup lists the available actions.

| Key | Action |
| --- | --- |
| `c` | New tab |
| `v` / `-` | Split right / down |
| `h` `j` `k` `l` | Focus left / below / above / right pane |
| `w` | Workspace / tab picker |
| `x` | Close focused pane |
| `z` | Zoom / unzoom focused pane |
| `Shift+X` | Close tab |
| `q` | Detach (close window) |
| `Shift+N` | New workspace |
| `Shift+T` | Rename tab |
| `Shift+D` | Close workspace |
| `b` | Toggle sidebar |
| `e` | Focus the files explorer (shows the side panel on its Files tab) |

`Esc` or any unbound key cancels. Pressing `Ctrl+B` again sends a literal `^B` to the focused terminal, so nested tmux/TUI apps still work.

## Install

1. herdr-factory's `install.sh` (at the repo root) builds this folder into `dist/mods/herdr-tui-prefix/` and links that to `~/.config/herdr-app/mods/herdr-tui-prefix/`.
2. Bind the key in `~/.config/herdr-app/keys.json`:

```json
{
  "global":   { "ctrl-b": "mod.open:herdr-tui-prefix" },
  "terminal": { "ctrl-b": "mod.open:herdr-tui-prefix" },
  "mod:herdr-tui-prefix": { "ctrl-b": "herdr-tui-prefix.send-prefix" }
}
```

Edit the `ACTIONS` list at the top of `main.ts` to change the bindings. Herdr hot-reloads mods, but not edits inside a symlinked folder: keep the repo's `watch.sh` running (it rebuilds first).
The `w` action expects a mod named `picker` (shipped with Herdr's defaults). The `e` action expects
the `herdr-explorer` mod in a layout block with id `files` inside a `panel-body` stack under a `panel` node
(as in the `herdr-factory` layout). An action can run several commands in order with `steps: [[command, args], …]`.

Check it with `herdr-app check ~/.config/herdr-app/mods/herdr-tui-prefix`.
