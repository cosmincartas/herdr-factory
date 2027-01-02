# Factory runs

Works through an issue, or a goal you write, on its own, and shows what is happening. In the
[Factory](../factory/README.md), select a project's issue and press **Start work…** (or `s`): pick a runbook, then
**Start**. There is no repository to choose: the project's root workspace is the one. **Hunt for bugs…** on a project
starts the runbook `hunt` the same way without an issue: you only pick the branch. For a goal, see
[Hand over a space](#hand-over-a-space).

## What a start does

1. Makes a branch and a worktree from the remote's default branch, fetched first, in Herdr's worktrees folder. The
   branch is `feat/<issue>-<title>`, or `fix/`, `docs/` or `chore/`: the runbook's `branch` says which. Without an issue it is `chore/hunt`.
   When the default branch isn't known, it starts from `main` or `master`: the remote's (`origin`) before the local one.
   Without either, it starts from what is checked out in the repository, and the run has a note that says so.
   When the branch or its folder exists already, the name gets `-2`, `-3`, …
2. Starts an orchestrator (Claude Code) in a terminal without a pane, and opens the worktree as a space that shows
   it. The space's **Run** tab opens beside it, once per run.
3. The orchestrator follows the [runbook](../../skills/runbooks/README.md) and starts scouts, workers, reviewers and testers
   through the `shepherd` skill.

The worktree of an issue's run is made from the repository of the project's root workspace, whatever its remote is.
The dialog shows the branch and folder beforehand: when that name is taken
or the folder would be another one by then, the start fails and the dialog shows the new ones. It also fails when the root is gone or isn't in a git repository.
A start that fails leaves no run, worktree or branch, except when its orchestrator can't be ended (see below).

Closing that pane, tab or space leaves the orchestrator and its agents running: **Orchestrator** in the strip, or **Open terminal** beside it in the
Run tab, shows it again. Once the run is over, it ends 10 seconds after nothing shows it any more. When it is
stopped or killed, what shows it closes too; when it exits by itself, a plain shell stays there. One that ends without
finishing its run (a crash, a kill) leaves a failed run, which is no longer in the way of another. A run that was
started with its orchestrator in a pane of its own stays as it was: closing that pane ends it.

A project's issue can start from another branch, local or of any remote, for that start only: `--base` takes its full
ref or short name (a local branch wins over a remote one), not a tag or a commit. A remote branch is fetched first. When
that fails, the run starts from the last fetched state and has a note; when the remote says it no longer has a branch you
picked, the start fails. A local branch is used as it is. The new branch never tracks the one it starts from. The run
shows the branch it started from; its size of changes and reviews cover only its own commits.

It stops at local commits and a report with a proposed pull request text: it is told never to push, open a pull request
or touch the issue.

## Hand over a space

When you have started something yourself, agents can go on from there: press **Hand to the factory…** above the Changes tab
or in the space's right-click menu. It is there for a space on this computer, in a git repository, without a run that is
going. No issue is needed, and none is made.

Write the goal, choose a runbook, and say what the code that is already there is: a **draft** that the agents may rewrite
or drop, or **code to keep** that they build on. The run then works in that folder and on that branch, with the
orchestrator in a new tab. On the default branch you have to tick that the run commits there.

**Commit your changes first.** It doesn't start while files are uncommitted, new ones included (ignored ones don't count),
and it never commits them for you. The window names them, and looks again when you come back to it from another window or
press **Look again**. It also refuses on a detached HEAD, on conflicts, and during a merge, rebase, cherry-pick or revert.

A start that fails, and **Stop**, leave the folder, its branch and your changes as they are. Stop ends only the run's own
terminals, those that show its orchestrator included, and the space is a plain one again. Commits that the agents made stay.

## Order and evidence

The orchestrator reports its stages with the run's `progress` script. A runbook's [flow](../../skills/runbooks/README.md#order-and-evidence)
says in which order they go and what each needs, and a step that doesn't fit is refused: nothing is written, and the
answer says what is missing and what can be done next. The runbooks here all have one.

With a flow the orchestrator sees only the current stages: its brief has the names of all of them and the text of the
first, `progress` prints the text of each stage that a report unlocks, and `progress instructions` prints those of the
open stages again. The **Run** tab shows all of them.

| The orchestrator runs, in the run folder | |
|---|---|
| `progress stage <stage> done "…" --result agents/<name>/<file>` | an agent's result as evidence; `<name>` starts with its role |
| `check <command> [arguments]` | runs the command in the worktree and records command, exit code, output and commit; prints the output's end, less of it when it passed |
| `progress question-answer '<words>'` | records what you answered in its terminal |
| `progress stage … --exception <question id>` | passes one refused step on the strength of that answer |

A review and a check count only for the last commit. After a question, no stage moves until your answer is recorded. An
exception passes only the retry limit or missing evidence, never the order, a gate or an open question. It names the
answer to the run's last question, works once, shows in the activity log, and `report.md` has to mention it. `progress`
starts no command that it is given, and only reads with git, which may run a filter that your git settings name, as any
`git status` does. So `check` is a script of its own, which the orchestrator isn't allowed ahead: its permission check
judges each call.

Notes, `finish needs-you`, `finish failed` and **Stop** work in every state. If a process was killed while it wrote, stages
are refused with the name of the `events.lock` to delete. A run by a runbook without a flow, or from before there were
flows, accepts every step, and gets the whole runbook in its brief.

### What the Factory can't check

- Whether the work is good. A result only has to be there, from the right role and late enough; the tester's result for
  `verify` may be older than the last commit, and may report a failure.
- Who wrote a file: the role is the folder's name, and file times, the results and `events.jsonl` itself can be forged.
- Whether a command tests anything. One command that passed at the last commit is enough; others that failed there are
  only named. Untracked files that change while a check runs don't void it.
- A command that switches the commit or edits tracked files and puts them back itself: a check looks before and after.
- What your answer meant: a "no" also works for an exception. The activity log shows the words.
- A needless restart of an earlier stage gets around the retry limit (`design working`, `design skipped`,
  `build working`), as a stage that waits for that reason isn't counted as going back.
- Commits made after the last stage was done, and an agent that acts without reporting.

## Approval gates

A run can stop for your approval at its specs, implementation plan or fix path. Which gates are on is set in the
[Factory](../factory/README.md); a run keeps the ones it started with. A run that waits at a gate asks you, says which
gate it is, and has **Review** in place of **Answer**: on the strip (while the Run tab isn't open), the Run tab, its details and the Factory's
Dashboard. It opens one window over what you are looking at.

The window shows the document as the orchestrator reported it, with **Approve** and **Add Comment**. A comment is one
text of up to 8000 characters. The orchestrator revises the document and stops at the same gate again: a new review,
and the old one can't be answered any more. While the window is open, a newer revision shows only when you press
**Show revision**, and what you have typed stays, also text you added while a comment was on its way. Closing the window
drops a comment that wasn't sent. While an answer is sending, the window's buttons are off, the one to the orchestrator's
terminal included.

It says **Approved** or **Comment sent** only when the answer was delivered. When it was refused, the window says why and
you can try again. When nobody knows whether it arrived, it says so: look at the orchestrator's terminal. You can also
answer there, and the window then says that you did. A run's details list each approval and comment with its time.

Hand to the factory shows, under the runbook, the gates the run will stop at.

## What you see

Each state has a mark of its own, so that colour is never all that tells it: `!` asks you, `✕` failed, `–` stopped, `●`
working (it pulses), `✓` done, `○` not started or idle. Only what asks you is filled in the theme's `blocked` colour: the
question in the strip or the Run tab (whichever shows it) and a run's details. A failed run or an error has a red `✕` and ordinary words; a
warning has a plain `!`. A stage's bar is filled when done or being worked on, and hollow before; a failed or stopped one
has its mark in place of the bar. A selected item has another fill, never another border. In the sidebar the filled
`asks you` stands for the `!`, and the dot of a working run doesn't pulse.

In the sidebar, the run's space shows the issue's title (unless you named the space) and, under it, a bar per stage, the
state's mark and the state in words: the current stage, `asks you`, `ready to push` (`done` when the runbook has no `deliver` stage),
`failed` or `stopped`. A folded machine group says how many of its runs ask you. When one of a run's agents needs you,
a notification opens its terminal, also with the sidebar folded or hidden.

A run belongs to the space it was started in. When that space is closed, it belongs to a space of the same machine that is
open in its worktree. With several runs, the newest shows.

Above the terminals of a space with a run, a **strip** shows the issue, the runbook, the time, the stages and **Stop**
(press twice). Click a stage to see it in the Run tab. While the Run tab isn't open (another tab of the side panel is in
front, or the panel is hidden), a run that asks you something has its question in the strip in place of the stages, with
**Answer**, which opens the terminal that waits for you: you answer there. At an approval gate it is **Review** instead.
Click the question to open the Run tab. When no Run tab is in front (also when the layout isn't known), the strip keeps the
question. With the Run tab open, the strip keeps its first row (title, time and **Stop**) and shows the stages in its second, and
the tab has the question and how the run stands (the outcome, why it failed, where it stopped). To do without the strip, choose
**Run tab only** under Settings > Look > Run stages: the tab then has the title and the stages too.

In the space's side panel (the tabs at the right end of the tab row, only in a space with a run), the strip and the Run tab
say each thing once: the title and **Stop** are in the strip and not again in the tab, and how the run stands is in the tab
while it is open (when the tab is closed, the strip says it in a word: ready to push, failed, stopped, not reached).

- **Run:** first what happens now, or the question with **Answer** or **Review**: the text, and under it the stage and
  its time. A failed run says why, a stopped one at which stage, and a finished one how it ended, with its report right
  after. Then the agents that are alive, with **Open terminal** (the orchestrator last, with what it does), the stages
  that are finished, newest first, each with its result in full, and the stages that haven't started: "Next: …".
  Under them two folds, shut until you open them and open as you left them while the run goes on: what the agent was told
  for the selected stage (the runbook's text; for a run from before that was kept, today's if the stages still match) and
  the branch and where it started. A run on a goal also shows the goal; a run that isn't done shows the report last, then
  **Past runs…**. Click a stage to select it: its row is marked, and the first fold is about it; a selected stage that the
  list above doesn't show (not started, or whose own text the box leaves out) is a row of its own. Click the current one to follow the run again. **Stop** and an error (Stop that failed, runs that
  couldn't be read) are in the tab only when there is no strip above the terminals; the error is then under what
  happens now and never in place of the question. With the strip, they are in its first row.
- **Issue:** the issue's text as it was at the start, and a button that opens it in the browser. Not for a goal.

**Past runs…**, at the foot of the Run tab and on the Factory's Dashboard, lists the newest 200 runs and older ones that
are still going, also when their space is closed or their worktree is gone. The [Factory](../factory/README.md)'s Dashboard
shows the same runs on a board, a column per state, with filters. For the selected one both show:

- **Stages** of the runbook with their result and time, as the orchestrator reports them.
- **Agents**, live from Herdr: click one to open its terminal.
- **Needs you:** a question, a permission prompt, or an orchestrator that stopped early. **Answer** opens the right terminal.
  At an approval gate, **Review** opens the review window.
- **Approvals:** what you approved or commented on, and when.
- The branch, the one it started from and the size of its changes, the report, and an activity log.
- **Go to its space** selects the space, or opens the run's worktree as a space again.

**Stop** (press twice) ends the run's agents, which closes what shows its orchestrator, and keeps the worktree, branch and files. Remove the worktree from the
space's menu when you no longer need it. While one of its terminals can't be ended, the run goes on and says why: press
Stop again. A start that fails after its terminal opened, and can't end it, also stays as a run that you can stop.

## Runs on another machine

With herdr-factory on two machines that Herdr connects (`hc machine ls`), each shows the other's runs, for example
those of `jarvis` on your laptop. Install or update herdr-factory on both, at the same version.

- A run of `jarvis` has its strip, its Run and Issue tabs and its line in the side bar in its space there, as on
  `jarvis` itself. Answer, Review, Stop and Orchestrator work from either machine.
- Start work on a project of `jarvis` in the Factory (`../factory/README.md`) makes the run there: its worktree, its
  agents, its logins, its runbooks and its approval gates. Herdr doesn't have to be open on `jarvis`; its space opens
  where you pressed Start. The run goes on when you close Herdr or lose the connection.
- While `jarvis` can't be reached, its runs that were going say so, with the stage they were last seen in, and have no **Stop**.

Nothing is copied between the machines. The store asks `jarvis` for its list over Herdr's own connection, every 5
seconds while a run goes there, every 15 seconds else and every minute while the window is hidden; only a list with
news is sent. Everything about a run is done by the built `helper/runs.mjs` on the run's machine. A machine without herdr-factory
is left alone.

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
- `repos`: folders of your code, under a GitHub `owner/repo` or a Jira project's key. Nothing here reads or writes them.
- `acpViewAgent`: not for runs. `"sdk"` makes Claude (ACP) run Claude through the Agent SDK; see
  [mods/acp-view](../acp-view/README.md).

## Needs

The `shepherd` skill in `~/.claude/skills`, its five roles in `hc templates`, Node.js, and the Herdr window open.
The roles run with the command in their own template. One without a permission mode asks you before most commands.

## How it works

`helper/engine.ts` makes each run's folder, `~/.local/state/herdr-factory/runs/<id>/`, and `helper/state.ts` reads the
run from it. The folder has `run.json`, `events.jsonl` (append-only; the state is read from it), `issue.md` or `goal.md`,
`brief.md`, `report.md`, `agents/`, the `progress` script the orchestrator reports with, the `check` script and its `checks/`,
and an `answer-<question>.json` from just before an answer is sent. Without an answer event after it, nobody knows
whether the answer arrived, so it is never sent again. Agents are found by shepherd's label, `shepherd=<id>`, and the orchestrator by `factory.run=<id>`. A terminal that
shows the orchestrator runs `hc attach` and labels itself `factory.view=<id>` for as long as it does (`show` opens one).
Once `hc attach` returns, it ends its own terminal if `hc get` says that the orchestrator was killed.

The engine (`engine.ts` and the files it imports) knows git and `hc`, and not Herdr. The projects' issues, the folder for
worktrees and the opening of a space or tab it asks of a `Host`: `helper/herdr.ts` is Herdr's, and `helper/lifecycle.ts`
gives it to the engine. `test/engine.test.mjs` fails when a file of the engine imports those two or names Herdr's program.

The helper is TypeScript. The build writes it to `dist/mods/runs/helper/` as `.mjs` files without types, and a run's
`progress` and `check` scripts call the files that it was started from. Runs started before the build existed (#51)
have to end before this update, because their scripts call the source file, which is gone.

The runbooks are in [`skills/runbooks/`](../../skills/runbooks/README.md), and the rules that a brief puts around one in
`brief/`. `run.json` keeps the flow the run started with. `helper/flow.ts` has the rules and no file access, `facts.ts` reads git
and the run folder, and `check.ts` runs checks. A step is judged and written while `events.lock` is held, so of two
reports at once that can't both be right, one is refused. A lock that is left over is never taken over.

`shared/runs/store.ts` shares the runs between the mods that show them (`runs`, `factory-side`, `factory-tabs`, `factory`). One open mod
leads: it lists the runs when their files change, sends the notifications and asks `reap` to end the orchestrators of runs that are over (it decides from the
files and `hc` as they are then), and the others read its result. When it
closes or reloads, another takes over within about 8 seconds. `shared/runs/state.ts` works out what a run looks like, and
`shared/runs/machine.ts` where things are on another machine (`../acp-view` uses it too). `shared/runs/ui.ts` (buttons, state marks, stage rows and bars,
errors, Stop) and `shared/runs/detail.ts` (one run's details) are used by `factory` as well, so that Past runs and its Dashboard show the same.
The build gives each mod its own build of these files; the runs themselves are one object on `globalThis`.

`list` gives the newest 200 runs with their last 20 events, without reports or diffs. Older runs that are still going
follow in short: without events, and with the start of each stage's text. The oldest of those are left out when the list
would pass 6 MiB, because Herdr reads at most 8. Each run keeps its last 3 reviews there (one in short), with notes and
comments cut to 200 characters; `reviews` gives all of one run's, which its details and the review window read. `diff` gives the size of one run's changes, `stages` what its
runbook says per stage, and `texts` each stage's text in full with their `textHash` (the one that `list` gives an older run's entry), which the Run tab reads for an older run that is still going.

These commands use the built helper, which is there after `./install.sh`:

```sh
node dist/mods/runs/helper/runs.mjs list
node dist/mods/runs/helper/runs.mjs diff <run>
node dist/mods/runs/helper/runs.mjs stages <run>
node dist/mods/runs/helper/runs.mjs texts <run>
node dist/mods/runs/helper/runs.mjs reviews <run>
node dist/mods/runs/helper/runs.mjs show <run> --space <id>
node dist/mods/runs/helper/runs.mjs reap <run>
node dist/mods/runs/helper/runs.mjs answer <run> <option's index> --asked <time of the question>
node dist/mods/runs/helper/runs.mjs options --issue <key> --root <folder>
node dist/mods/runs/helper/runs.mjs start --issue <key> --runbook bug --root <folder> --branch <branch that options showed> --folder <its folder>
node dist/mods/runs/helper/runs.mjs start --issue <key> --runbook bug --root <folder> --base origin/release/2.4
node dist/mods/runs/helper/runs.mjs options --runbook hunt --root <folder>
node dist/mods/runs/helper/runs.mjs start --runbook hunt --root <folder> --base origin/release/2.4
node dist/mods/runs/helper/runs.mjs options --worktree <folder> --space <id> --goal <text>
node dist/mods/runs/helper/runs.mjs start --worktree <folder> --space <id> --existing draft --runbook feature --goal <text>
node --test mods/runs/test/*.test.mjs
```

## Known gaps

- Stages are what the orchestrator reports, checked as [above](#order-and-evidence); only the agents' status is observed.
- The no-push rule is an instruction checked by Claude's auto mode, not a technical block.
- In a space you handed over, nothing but the brief stops an agent from running a destructive git command in your folder.
- Blocked agents are only announced while a layout with `factory-tabs` or `factory-side`, or one of the dialogs here, is open.
- An agent that was already waiting is announced again after Herdr restarts.
- While no pane shows the orchestrator, Herdr doesn't announce that it waits; the strip and the sidebar still say so.
- The orchestrator's terminal isn't kept: a restart of herdr-core ends it.
- A run that is over and has 200 newer ones leaves the list, so its hidden orchestrator isn't ended any more.
- A run works in one repository, on one machine, and old run folders aren't cleaned up.
- A space on another machine can't be handed over from here: do that on its own machine.
- A run that needs you on another machine is announced here only while Herdr is connected to it.
