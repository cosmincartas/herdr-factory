# Factory

A screen over the whole window, opened by the **Factory** button in the tab row (`factory-tabs`).
Its side menu has the Dashboard (empty for now), your projects, and suggested ones. The X or Escape
closes it; Escape first leaves a text field, the choice list or the remove question, or clears the
issue search.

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
(`+` when a list was cut off). Nothing is written to a tracker. The selected issue's details and
description are beside the list, with **Open in GitHub** or **Open in Jira**. Raw HTML in a
description isn't rendered, and only web addresses open.

The filters combine: All, GitHub or Jira; **Recently updated** or **By status** (doing, then todo,
then the rest); **Assigned to me**; and a search over title, reference, labels and people that wants
every word. An issue whose tracker didn't say who you are is left out of Assigned to me, and the tab
says so. At most 200 rows are drawn.

| Key | What it does |
|---|---|
| `j` `k`, arrows | select the next or previous issue |
| `/` | search |
| `o` | open the issue in the browser |
| `r` | refresh |
| Escape | clear the search, then close |

The keys do nothing while a text field has the keyboard, or with a modifier.

The list comes from the helper of `../issues` (see its README for the logins and `limit`), which
writes `~/.local/state/herdr-factory/project-issues.json`. The tab shows that file at once and has it
fetched again when it is older than 5 minutes, when a project's sources changed, or with `r` or
**Refresh**. A source that fails keeps its older issues and says why; **Reconnect** shows when the
login is the problem, and opens a terminal for it.

## Rules

- A root must be in a git repository. A worktree counts as its main checkout.
- Two projects can't have the same root. They can read the same Jira project or GitHub repository.
- When none of a project's GitHub repositories matches a remote of its root, Setup warns. It blocks
  nothing.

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
