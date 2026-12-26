# Factory

A screen over the whole window, opened by the **Factory** button in the tab row (`factory-tabs`), which shows the
Dashboard, or by **From an issue…** in New space (`../issues`), which shows the Issues tab of the current space's
project: the one whose root workspace is in the same git repository as the space's folder (a worktree counts). Else,
also for a space on another machine, it shows the first project's, and without projects the Dashboard. A page you choose
before git has answered stays.

Its side menu has the Dashboard (**Past runs…**, which closes the screen and lists the factory runs, see
[`../runs/README.md`](../runs/README.md)), your projects, suggested ones, and **Connections** at its foot. The X or
Escape closes it; Escape first closes the branch list of the Start work dialog, then the dialog, leaves a text field, the
choice list or the remove question, or clears the issue search.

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
`../runs/helper/runs.mjs` does the work (see `../runs/README.md`).

**Start from**, below the runbooks, is the branch the new one starts from. It shows the repository's
default branch, marked "default", until you pick another. A click or `↓` opens the list of local and
remote branches, most recently committed first, with a filter. The choice counts for this start only:
it isn't remembered, and it stays when you pick another runbook or a start fails.

- While a run on the issue is going, the dialog names it: **Go to its space** closes the screen and
  goes there, **Start another** makes a second run.
- A missing `shepherd` skill or role is named, and Start is disabled.
- A root that is gone or no longer in a git repository is named, with **Open Setup**.
- A failed start leaves the dialog open with the reason. A branch name taken meanwhile makes
  nothing, and the new name is shown.
- While a start is going, the branch can't be changed.

| Key | What it does in the dialog |
|---|---|
| `↓` | open the branch list, on the selected branch |
| `↑` `↓` | in the list: move |
| Enter | in the list: pick the branch, never start. Else the main button: **Start**, or with a run going **Go to its space** (never a second run) |
| Escape | close the list only, else the dialog |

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
