# Runbooks

How the factory works through an issue, or a goal you wrote, one file per scenario. **Start work…** on a project's issue in the Factory
and **Hand to the factory…** offer them, and the orchestrator follows the chosen one with the `shepherd` skill.

| Runbook | For | Ends with |
|---|---|---|
| `bug.md` | Something is broken | Commits with a test, and a report |
| `feature.md` | Something new (the default) | Commits, and a report per acceptance criterion |
| `docs.md` | Pages to write or change | Commits, and a report |
| `investigate.md` | A question, spike or epic | A report; no code changes |

`common.md` comes before every runbook: the rules on agents, progress, commits and what a run must never do.

## Approval gates

A run can stop at a gate with a document for you to approve or comment on. `feature.md` has **Specs** (`criteria.md`)
and **Implementation plan** (`plan.md`), `bug.md` has **Fix path** (`fix.md`). All are off until you switch them on; the
switches count for all projects and for runs that start later, and are kept in `~/.config/herdr-factory/gates.json`:

```sh
node mods/runs/helper/runs.mjs gates                        # the gates, and which are on
node mods/runs/helper/runs.mjs gates set feature plan on    # or off
```

A gate is a block that ends the section of its stage:

```md
<!-- gate specs: Specs -> criteria.md -->
What the orchestrator is told: the document to write and what not to do before it is approved.
<!-- /gate -->
```

- The id is `a-z`, `0-9` and `-`, the title at most 40 characters, the file a `.md` in the run folder (not `brief.md`,
  `issue.md`, `goal.md` or `report.md`). A block that is mistyped or doesn't end its stage makes the runbook unusable.
- With a gate off, its block and the blank lines before it aren't part of the run's instructions. With one on, the
  rules in `gates.md` also follow the runbook.

## Add one

Create `<name>.md`. It shows up the next time the dialog opens:

```md
---
name: upgrade
title: Upgrade a dependency
description: One line for the dialog.
match: dependency, upgrade, bump
branch: chore
stages: prepare, upgrade, verify, deliver
---

## prepare
…one section per stage, in the same order…
```

- `match`: words that suggest this runbook. In the issue's type or labels they count 3, in its title or the goal 1.
- `branch`: what the branch of a run on an issue starts with, as in `chore/<issue>-<title>`. Optional: without it, `feat`.
- `stages`: what Herdr shows for a run. They must equal the `##` sections, or the runbook can't be used.
- `{{run}}`, `{{dir}}`, `{{ref}}`, `{{url}}`, `{{worktree}}`, `{{branch}}` and `{{base}}` are filled in. For a goal, `{{ref}}`
  is "the goal" and `{{url}}` is "none". `common.md` also uses `{{task}}` (where to read the issue or the goal) and
  `{{code}}` (what the code in the person's own folder is; empty for an issue).

A run keeps the brief it started with, so editing a runbook changes only later runs.
