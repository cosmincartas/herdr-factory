# Runbooks

How an issue, or a goal you wrote, is worked through, one file per scenario. **Start work…** on a project's issue in the
Factory and **Hand to the factory…** offer them, and **Hunt for bugs…** on a project starts `hunt.md` without an issue. The
orchestrator follows the chosen one with the `shepherd` skill.

This folder is also the `runbooks` skill: with [`SKILL.md`](SKILL.md) an agent follows a runbook without the Factory, and
keeps its rules on trust. [`install.sh`](../../install.sh) links it into `~/.agents/skills` and `~/.claude/skills`. The
Factory reads the runbooks from the repository, installed or not. This folder isn't built: the link points here, and
`runbooks.ts` finds it from `mods/runs/helper/` and, built, from `dist/mods/runs/helper/`.

| Runbook | For | Ends with |
|---|---|---|
| `bug.md` | Something is broken | Commits with a test, and a report |
| `feature.md` | Something new (the default) | Commits, and a report per acceptance criterion |
| `docs.md` | Pages to write or change | Commits, and a report |
| `investigate.md` | A question, spike or epic | A report; no code changes |
| `hunt.md` | Bugs nobody knows of yet | A report of the bugs that reproduce; no code changes |

In a Factory run, [`common.md`](../../mods/runs/brief/common.md) comes before every runbook: the rules on agents,
progress, commits and what a run must never do. A runbook with a [flow](#order-and-evidence) also gets
[`flow.md`](../../mods/runs/brief/flow.md).

## The explorer role

`hunt.md` lets agents explore freely from random starting points. That is the role `explorer`, which `shepherd` doesn't
ship. Install it from this folder, on each machine where a hunt runs:

```sh
mkdir -p ~/.config/herdr-core/templates && cp -i templates/explorer.md ~/.config/herdr-core/templates/
```

Without it a hunt uses `tester`, which is made for given scenarios and finds less that is unexpected. Explorers run on the
model that `explorer.md` names, up to 3 a round and 3 rounds. Their results are in `agents/tester-…/`, because a run counts
only `shepherd`'s own roles as evidence.

## Order and evidence

Four optional header lines, a runbook's **flow**, say in which order its stages go and what each needs. With any of them,
`progress` accepts a step only when they allow it. With none, it accepts every step, and the order is only an instruction.

```
needs: review < build, verify < build, deliver < review + verify
optional: design
retry: build 1
evidence: scope criteria.md, build commit, review reviewer after commit, verify tester after build + check, deliver report.md + clean + current review + current verify
```

Each key is one line, its entries separated by `,`. A misspelled key makes the runbook unusable: in a header with a flow
any key that isn't a header's, in one without, a key one letter off one of these four.

- `needs`: what must be done or skipped before a stage starts. A stage that isn't named needs the one before it. Starting
  a finished stage again takes back every stage that needs it.
- `optional`: the stages that may be reported `skipped`. One with its approval gate on can't be.
- `retry`: how often (0 to 9) a stage may start again after it was done; one that isn't named has no limit. It doesn't
  count when the stage waits because an earlier one was started again, nor after `finish done`.
- `evidence`: what `done` needs on a stage, its items joined by `+`:

| Item | What has to be there |
|---|---|
| `criteria.md`, or any `.md` | that file in the run folder, not empty |
| `commit`, `no-commit` | a commit since the base, or none |
| `clean` | no uncommitted changes; in a handed-over space they are only recorded |
| `check` | a `check` that passed at the last commit |
| `scout`, `oracle`, `worker`, `reviewer`, `tester`, `agent` | a result named with `--result`, of an agent of that role (`agent`: any) |
| … `after commit`, … `after <stage>` | that result was written after the last commit, or after that stage was done |
| `current <stage>` | that stage is skipped, or was done for the last commit |

`after <stage>` and `current <stage>` name a stage that this one needs, directly or not. A flow that names an unknown
stage, has a cycle or is mistyped makes the runbook unusable, and the dialogs say why.

With a flow, the orchestrator starts with the names of the stages and the text of the first one only; `progress` prints a
stage's text when a report unlocks it. So a stage's section has to say all that the stage needs. The words before the
first stage are always there. What the rules can't see is in
[Factory runs](../../mods/runs/README.md#what-the-factory-cant-check).

## Approval gates

A run can stop at a gate with a document for you to approve or comment on. `feature.md` has **Specs** (`criteria.md`)
and **Implementation plan** (`plan.md`), `bug.md` has **Fix path** (`fix.md`). All are off until you switch them on; the
switches count for all projects and for runs that start later, and are kept in `~/.config/herdr-factory/gates.json`:

```sh
node dist/mods/runs/helper/runs.mjs gates                        # the gates, and which are on
node dist/mods/runs/helper/runs.mjs gates set feature plan on    # or off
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
  rules in [`gates.md`](../../mods/runs/brief/gates.md) also follow the runbook.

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
evidence: upgrade commit, verify check, deliver report.md + clean
---

## prepare
…one section per stage, in the same order…
```

- `match`: words that suggest this runbook. In the issue's type or labels they count 3, in its title or the goal 1.
- `branch`: what the branch of a run on an issue starts with, as in `chore/<issue>-<title>`. Optional: without it, `feat`.
- `issue`: `optional` lets a run start in a project without an issue, on a branch like `chore/<name>`; its goal is the
  runbook's title and the branch it starts from. Without this line a start in a project needs an issue.
- `stages`: what Herdr shows for a run. They must equal the `##` sections, or the runbook can't be used.
- `{{run}}`, `{{dir}}`, `{{ref}}`, `{{url}}`, `{{worktree}}`, `{{branch}}` and `{{base}}` are filled in. For a goal, `{{ref}}`
  is "the goal" and `{{url}}` is "none". `common.md` also uses `{{task}}` (where to read the issue or the goal) and
  `{{code}}` (what the code in the person's own folder is; empty for an issue).
- Those here use no placeholder and name no Factory command, so that they also work as a skill: they say "ask the
  person" or "skip this stage", and `common.md` says what that is in a run.

A run keeps the brief and the flow it started with, so editing a runbook changes only later runs.
