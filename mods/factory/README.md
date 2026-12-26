# Factory

A screen over the whole window, opened by the **Factory** button in the tab row (`factory-tabs`).
Its side menu has the Dashboard, your projects, suggested ones, and **Connections** at its foot.
The X or Escape closes it; Escape first closes the Start work dialog, leaves a text field, the choice
list or the remove question, closes a run's details, or clears the search.

## Dashboard

Every factory run, of all projects, also when its space is closed or its worktree is gone (see
[Factory runs](../runs/README.md)), in three groups:

- **Needs you:** a card per run with the question in full, **Answer** when a terminal waits, and
  **Go to its space**. Answer closes the screen and opens that terminal: you answer there.
- **Working:** a row with the project, title, reference, runbook, a bar per stage, the state in words
  and how long it has been going.
- **Ended:** done, failed and stopped, also a run whose orchestrator died; with how long ago it ended.

Needs you and Working are newest first by start, Ended by end. The side menu says how many runs need
you. **Go to its space** isn't there when both the space and the worktree are gone.

Selecting a run shows its details beside the list, as **Past runs** does: stages, agents, the branch
and size of its changes, report, activity, **Open issue** and **Stop** (press twice). The size and the
report are read for the selected run only.

A run belongs to the project whose root is in the same git repository as the run's repository, also
when the root is a subfolder or a linked worktree. A run of no project is under **Other folders**.

The filters combine: All, Needs you, Working or Ended; a project; and a search over title, reference
and project that wants every word.

| Key | What it does |
|---|---|
| `j` `k`, arrows | select the next or previous run |
| `/` | search |
| Escape | close the details, then clear the search, then close |

The Dashboard shows the helper's list; see [Factory runs](../runs/README.md#how-it-works) for its limits.

## Projects

A project is one repository on this computer, its **root workspace**, and the places its issues come
from: GitHub repositories (`owner/repo`) and Jira project keys. A project has the tabs **Issues**
and **Setup**; Setup renames it, changes the root, adds and removes issue sources, and removes it.
Removing only forgets the project: no folder, space or login is touched.

**+** and **Change…** offer the repositories of the open spaces on this computer, and **Choose
folder…**. Git looks at what you pick again before it is saved, and only one pick is taken at a
time. A new project is named after the repository's folder, with the root's GitHub repository,
if it has one, as its first issue source.

Suggested, with **Add project**:

- a repository that is open in a space on this computer and has a GitHub remote (`origin` when that
  is on GitHub, else the first remote that is);
- a folder under `repos` in `factory.json` (see `../runs/README.md`). Under a Jira key, that key is
  an issue source too. `factory.json` isn't changed.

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

The filters combine: All, GitHub or Jira; **Recently updated** or **By status** (doing, then todo,
then the rest); **Assigned to me**; and a search over title, reference, labels and people that wants
every word. An issue whose tracker didn't say who you are is left out of Assigned to me, and the tab
says so. At most 200 rows are drawn.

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
suggested one is selected), then **Start**. It shows the worktree's folder and the branch before
they are made. The run starts from the project's root workspace, whatever `factory.json` remembers
and whatever remote the root has; `factory.json` isn't written. `../runs/helper/runs.mjs` does the
work (see `../runs/README.md`).

- While a run on the issue is going, the dialog names it: **Go to its space** closes the screen and
  goes there, **Start another** makes a second run.
- A missing `shepherd` skill or role is named, and Start is disabled.
- A root that is gone or no longer in a git repository is named, with **Open Setup**.
- A failed start leaves the dialog open with the reason. A branch name taken meanwhile makes
  nothing, and the new name is shown.

| Key | What it does in the dialog |
|---|---|
| Enter | the main button: **Start**, or with a run going **Go to its space** (never a second run) |
| Escape | close the dialog only |

Nothing else reaches the screen behind, and Enter, Escape, Cancel and Start do nothing while a
start is going. Afterwards the issue's details say **Handed to the factory**, with **Go to its
space**, until you select another issue.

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
The token reaches `../issues/helper/connections.mjs` over this computer's loopback, not as an argument
or in a file. **Use your own OAuth app instead** opens the terminal login. See `../issues/README.md`.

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

## Tests

```sh
node --test mods/factory/test/*.test.mjs
herdr-app check mods/factory
```
