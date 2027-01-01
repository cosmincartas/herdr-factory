# Subagents

A floating window that lists the subagents herdr-core can start by name (what `hc templates` reports), and adds or
edits them. Open it from the command palette: **Subagents**.

Each row shows the program's icon, the name to use in `hc run <name> "<task>"`, its model and effort, the
description, how many are running now, and **not installed** when Herdr can't find the program. Hover a row
for the full command.

**Edit** changes a subagent's harness (Claude Code, Codex, Pi), model, reasoning, description and instructions.
**Duplicate** starts a new one from an existing one, **New** from nothing. The form shows the command it will write:

- With the same harness, only the model and effort change; other flags stay as written.
- Another harness starts from its plain command (`codex --no-daemon` for Codex), so the old one's flags go.
- The model field takes any name. The suggestions are Codex's cached list, `pi --list-models`, and a fixed list in
  `data/models.ts` for Claude Code, which has no command that lists them.

Subagents are Markdown files in `~/.config/herdr-core/templates/`; the list follows that folder while open. A file
that changed on disk since the form opened isn't overwritten. Agents already running keep the command they started with.

Keys: `n` new, `r` refresh, `Esc` back or close (asks once about unsaved changes). Commands for `keys.json` or
`herdr-app do`, while the window is open: `subagents.refresh`, `subagents.new`, `subagents.edit-<name>`.

```sh
node --test mods/subagents/test        # command lines, template files, model lists
```

## Known gaps

- Only this computer's templates are listed. **running** counts matching template names on every machine.
- Another harness's template can be edited, but not its model or effort: change its `command:` line in the file.
- No rename or delete: do that on the file.
- An agent CLI's own subagents (such as `.claude/agents`) aren't listed: herdr-core doesn't know them.
