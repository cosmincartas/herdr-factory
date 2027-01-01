# Factory

A screen over the whole window, opened by the **Factory** button in the tab row (`factory-tabs`), which shows the
Dashboard, or by **From an issue…** in New space (`../issues`), which shows the Issues tab of the current space's
project: the one whose root workspace is in the same git repository as the space's folder (a worktree counts). Else,
it shows the first project's, and without projects the Dashboard. A page you choose
before git has answered stays.

Its side menu has the Dashboard, your projects, and **Connections** and **Configuration** at its foot. The X closes it.
Escape takes the first of these: close the branch list of the Start work dialog; close an open dialog; close the open
**Machine** or **Project** list above the Dashboard's board; empty the text field that has the keyboard (Setup's name gets
the project's back) and leave it; close the list of **Change…**; close the remove question; close a run's details; clear
the text of a search; close the screen.

## Dashboard

Every factory run, of all projects, also when its space is closed or its worktree is gone (see
[Factory runs](../runs/README.md)), on a board with four columns, each with its count and its own scroll:

- **Needs you:** the question in full, **Answer** when a terminal waits, and **Go to its space**. Answer closes
  the screen and opens that terminal: you answer there. A run that waits at an approval gate says which one, and has
  **Review** instead: the document, with **Approve** and **Add Comment**, in a window over the screen, which stays
  (see [Factory runs](../runs/README.md)).
- **Working:** the runs that are going, with how long they have been.
- **Ready to push:** done, with a deliver stage (an investigation has none) and the worktree still there.
- **Ended:** all else that is over: done without a deliver stage or without its worktree, failed and stopped, also
  a run whose orchestrator died. It shows the 10 latest; **Show all** shows the rest until you leave the Dashboard.

A card has the state's mark, the project, reference, runbook, time, title, a bar per stage, the state in words and its
button. The question of a run that needs you is filled in the theme's `blocked` colour, and the side menu's count of
those runs too; see [Factory runs](../runs/README.md#what-you-see) for the marks and bars. The selected card has another
fill and the same border.
A run moves to another column by itself. Needs you and Working are newest first by start, Ready to push and Ended
by end. The side menu says how many runs need you. **Go to its space** isn't there when both the space and the
worktree are gone. Whether a worktree is there is as of when the Dashboard was opened: one removed while it shows
can take a minute to count, and then its run goes from Ready to push to Ended.

The columns share the width and don't get narrower than their cards need: in a narrow window or with the details
open, the board scrolls sideways. Beside the details it keeps at least one column, and the details narrow a little;
when both still don't fit, they scroll sideways together. In a low window, what is above the board scrolls by itself.

Selecting a run shows its details beside the board, as **Past runs** does: the title and state once (the text of the
stage that the state box says isn't repeated in its row), each stage with its result in full, agents, the branch
and size of its changes, approvals and comments, report, activity, **Review** at a gate, **Open issue** and, while it is going, **Stop** (press twice). The size and the
report are read for the selected run only.

A run belongs to the project whose root is in the same git repository as the run's repository, also
when the root is a subfolder or a linked worktree. A run of no project is under **Other folders**.

The filters combine: a runbook; a project; and a search over title, reference and project that wants every word.
The counts are of what they keep, also of the runs that Ended doesn't show.

| Key | What it does |
|---|---|
| `j` `k`, up, down | select the next or previous run of the column |
| `h` `l`, left, right | go to the next column that has runs |
| `/` | search |
| Escape | close the open list above the board, then the details, then clear the search, then close |

The Dashboard shows the helper's list; see [Factory runs](../runs/README.md#how-it-works) for its limits. **Past runs…**
at the top closes the screen and lists them in a dialog.

## Projects

A project is one repository, its **root workspace**, and the places its issues come
from: GitHub repositories (`owner/repo`) and Jira project keys. A project has the tabs **Issues**
and **Setup**; Setup renames it, changes the root, adds and removes issue sources, and removes it.
Removing only forgets the project: no folder, space or login is touched.

**+** beside Projects, and **+ Add a project** on the empty Dashboard, open the **Add a project** dialog over the screen.
**Choose folder…** asks for a folder; the dialog shows it and where its issues would come from: the root's GitHub
repository (`origin` when that is on GitHub, else the first remote that is), or that it has none. **Add project** has git
look again, saves the project and opens its Setup. A new project is named after the repository's folder, and its root
is the repository's main checkout, also when you chose a subfolder or a linked worktree. With another machine that has
herdr-factory, **Machine** says on which one the project is added: that of the page you are on, until you pick another.

A folder outside git, or of a repository that a project already has, is refused in the dialog and nothing is saved.
Enter is **Add project**. Escape and **Cancel** close the dialog without saving, also while git looks; once the file is
being written they wait for it.

**Change…** offers the repositories of the open spaces on the project's machine, and **Choose folder…**. Git looks at what you
pick again before it is saved, and only one pick is taken at a time.

### Projects of other machines

A machine from `hc machine ls` that has herdr-factory too shows its projects under its own name in the side menu. Their
issues are fetched there, with that machine's logins, and **Start work** runs there (`../runs/README.md`, "Runs on
another machine"). The Dashboard has the runs of all machines: a card says which other machine it is on, and
**Machine** shows those of one.

**+** and **Setup** work for them as for this computer's: the project is written to that machine's file, and its git
looks at the folders. The system's folder picker only shows this computer, so there you pick a repository of the spaces
open on that machine, or type a path (`~/` is the home folder there).

You change its approval gates and its Jira login in the Factory of its own machine. While the machine can't be reached,
its issues stay as they were, Start work and Hunt for bugs are off, and a change to a project is refused with the reason.

## Issues

Every open issue of the project's GitHub repositories and every issue of its Jira projects that
isn't done, whoever is assigned, most recently updated first; the side menu shows how many there are
(`+` when a list was cut off). Nothing is written to a tracker. The selected issue's details,
description and comments are beside the list, with **Open in GitHub** or **Open in Jira**. Raw HTML in a
description or a comment isn't rendered, and only web addresses open.

Below the description are the number of comments and each comment with its author, age and text,
oldest first. Of more than 50, the newest 50 show, and a line says how many are left out. They are
fetched when an issue is selected (after a short delay, so moving through the list doesn't fetch for
each issue), not with the list, and are kept in memory only, for the last 50 issues. Selected again,
an issue shows them at once; when it was updated since, also while it is selected, they are fetched
again. A failure says why, with **Try again**, and keeps the older comments; it isn't retried until
you try again, select the issue again, or the issue is updated.

The filters combine: All, GitHub or Jira; **Recently updated** or **By status** (doing, then todo, then the rest);
**Assigned to me**; and a search over title, reference, labels, people, status, type and priority that wants every word.
An issue whose tracker didn't say who you are is left out of Assigned to me, and the tab says so. At most 200 rows are
drawn.

| Key | What it does |
|---|---|
| `j` `k`, arrows | select the next or previous issue |
| `/` | search |
| `o` | open the issue in the browser |
| `s` | start work on the issue |
| `r` | refresh |
| Escape | clear the search, then close |

The keys do nothing while a text field has the keyboard, or with a modifier.

The list comes from the helper of `../issues` (see its README for the logins and `limit`), which
writes `~/.local/state/herdr-factory/project-issues.json`. The tab shows that file at once and has it
fetched again when it is older than 5 minutes, when a project's sources changed, or with `r` or
**Refresh**. The same helper reads an issue's comments, with the login of its repository or project. A source that fails keeps its older issues and says why; **Reconnect** shows when the
login is the problem, and opens a terminal for it.

## Start work

**Start work…** in an issue's details, or `s`, opens a dialog over the screen: pick a runbook (the
suggested one is selected), then **Start**. It shows the worktree's folder, the new branch and the
branch it starts from before they are made. The run starts from the project's root workspace,
whatever `factory.json` remembers and whatever remote the root has; `factory.json` isn't written.
`../runs/helper/lifecycle.ts` does the work (see `../runs/README.md`). It opens the run's new space and
focuses it, and the Factory's screen closes, so that space is in front.

For a runbook with approval gates the dialog also says at which ones the run will stop, or that none is on;
they are switched in **Configuration**. When the settings can't be read it says why, and Start is disabled.

**Start from**, below the runbooks, is the branch the new one starts from. It shows the repository's
default branch, marked "default", until you pick another. A click or `↓` opens the list of local and
remote branches, most recently committed first, with a filter. The choice counts for this start only:
it isn't remembered, and it stays when you pick another runbook or a start fails.

- While a run on the issue is going, the dialog names it: **Go to its space** closes the screen and
  goes there, **Start another** makes a second run and closes the screen as **Start** does.
- A missing `shepherd` skill or role is named, and Start is disabled.
- A root that is gone or no longer in a git repository is named, with **Open Setup**.
- A failed start leaves the dialog open with the reason. A branch name taken meanwhile makes
  nothing, and the new name is shown.
- While a start is going, the branch can't be changed.

### Hunt for bugs

**Hunt for bugs…**, at the top right of a project, opens the same dialog without an issue: pick the branch to look at in
**Start from**, then **Start**. The run follows the runbook `hunt` in a worktree of its own (`chore/hunt`, `chore/hunt-2`, …),
changes no code and ends with a report of the bugs that reproduce. A project without an issue source has it too.

| Key | What it does in the dialog |
|---|---|
| `↓` | open the branch list, on the selected branch |
| `↑` `↓` | in the list: move |
| Enter | in the list: pick the branch, never start. Else the main button: **Start**, or with a run going **Go to its space** (never a second run) |
| Escape | close the list only, else the dialog |

Nothing else reaches the screen behind, and Enter, Escape, Cancel and Start do nothing while a
start is going. A start that works closes the screen; one that fails leaves it, and the dialog, open.

## Rules

- A root must be in a git repository. A worktree counts as its main checkout.
- Two projects can't have the same root. They can read the same Jira project or GitHub repository.
- When none of a project's GitHub repositories matches a remote of its root, Setup warns. It blocks
  nothing.

## Connections

The GitHub and Jira Cloud logins, shared by all projects. Each is tried when the page opens, after a
change and on **Check again**, and says whether it works and where it comes from. **Remove** is there
for the logins Herdr factory stores.

For Jira Cloud, enter the site (a pasted page address is fine), your Atlassian email and an
[API token](https://id.atlassian.com/manage-profile/security/api-tokens), then **Connect**: it is
checked with Atlassian before anything is saved. A rejected login fills in the form for a new token.
The token reaches `../issues/helper/connections.ts` over this computer's loopback, not as an argument
or in a file. **Use your own OAuth app instead** opens the terminal login. See `../issues/README.md`.

## Configuration

The approval gates, by runbook, each with its own switch: Feature has **Specs** and **Implementation plan**, Bug has
**Fix path**. All are off until you switch one on. They count for all projects, and for runs that start later: a run
keeps the gates it started with.

The page asks `../runs/helper/runs.mjs gates` (the built helper) when it opens and every 10 seconds, and `gates set` for each press;
presses are saved one after the other, in their order. The settings are in `~/.config/herdr-factory/gates.json`,
which only the helper writes. A file that can't be used is shown as an error, the switches are disabled and nothing
is written to it.

## The file

`~/.config/herdr-factory/projects.json`:

```json
{ "version": 1, "projects": [
  { "id": "app", "name": "app", "root": "/home/me/code/app", "color": "ansi6", "github": ["me/app"], "jira": ["APP"] }
] }
```

`id` never changes. `color` is `ansi1` to `ansi6`. A missing file means no projects. A file that
isn't JSON of this shape (an empty one too), or has another version, is shown as an error and never
written to; fields the Factory doesn't know are kept. The first save writes a temporary file beside
it and links that into place with `ln`, so the file is never half written.

## Code

`main.ts` draws the side menu, opens pages and dialogs, passes them keys and Escape, and reads each machine's
files. The five pages (Dashboard, Issues, Setup, Connections, Configuration) are classes in `views/`, each built
once per screen; Add a project and Start work are classes too, built anew each time the dialog opens. A class keeps
its own state, text fields and scroll positions, and gets only the callbacks and data that its file's `Deps` type
names. One `Keyboard` (`views/ui.ts`) makes the text fields and knows which one has the keyboard.

## Tests

```sh
node --test mods/factory/test/*.test.mjs
node build.mjs factory && herdr-app check dist/mods/factory
```
