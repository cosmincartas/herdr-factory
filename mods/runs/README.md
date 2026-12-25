# Factory runs

Works through an issue on its own, and shows what is happening. In **Issues**, select an issue and press **Start work…**
(or `s`): pick a runbook and a repository, then **Start**. All runs are in the command palette under **Factory runs**.

## What a start does

1. Makes a branch `factory/<issue>-<title>` and a worktree from the remote's default branch, in Herdr's worktrees folder.
2. Opens it as a space with an orchestrator (Claude Code), and a Runs pane beside it.
3. The orchestrator follows the [runbook](../../runbooks/README.md) and starts scouts, workers, reviewers and testers
   through the `shepherd` skill.

It stops at local commits and a report with a proposed pull request text: it is told never to push, open a pull request
or touch the issue.

## What you see

- **Stages** of the runbook with their result and time, as the orchestrator reports them.
- **Agents**, live from Herdr: click one to open its terminal.
- **Needs you:** a question, a permission prompt, or an orchestrator that stopped early. **Answer** opens the right terminal.
- The branch with the size of its changes, the report, and an activity log.

**Stop** (press twice) ends the run's agents and keeps the worktree, branch and files. Remove the worktree from the
space's menu when you no longer need it.

## Settings

`~/.config/herdr-factory/factory.json`, all optional:

```json
{
  "orchestrator": ["claude", "--permission-mode", "auto"],
  "repos": { "APP": "/home/me/projects/app", "owner/repo": "/home/me/projects/repo" }
}
```

- `orchestrator`: the command, which gets the first message as its next argument. Don't use a mode that skips permissions:
  the run reads text that other people wrote.
- `repos`: where an issue's code is. GitHub repositories are found by their remote beside your open spaces and this repo.
  For a Jira project choose the folder once; it is remembered here under the project's key.

## Needs

The `shepherd` skill in `~/.claude/skills`, its five roles in `hc templates`, Node.js, and the Herdr window open.
The roles run with the command in their own template. One without a permission mode asks you before most commands.

## How it works

`helper/runs.mjs` keeps each run in `~/.local/state/herdr-factory/runs/<id>/`: `run.json`, `events.jsonl` (append-only; the
state is read from it), `issue.md`, `brief.md`, `report.md`, `agents/`, and the `progress` script the orchestrator reports
with. Agents are found by shepherd's label, `shepherd=<id>`, and the orchestrator by `factory.run=<id>`.

```sh
node mods/runs/helper/runs.mjs list
node mods/runs/helper/runs.mjs start --issue <key> --runbook bug --repo <folder>
node --test mods/runs/test/*.test.mjs
```

## Known gaps

- Stages are what the orchestrator reports; only the agents' status is observed.
- The no-push rule is an instruction checked by Claude's auto mode, not a technical block.
- Runs are on this computer only, one repository each, and old run folders aren't cleaned up.
