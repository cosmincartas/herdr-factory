# Factory

A screen over the whole window, opened by the **Factory** button in the tab row (`factory-tabs`).
Its side menu has the Dashboard (empty for now), your projects, and suggested ones. The X or Escape
closes it; Escape first leaves a text field, the choice list or the remove question.

## Projects

A project is one repository on this computer, its **root workspace**, and the places its issues come
from: GitHub repositories (`owner/repo`) and Jira project keys. A project's **Issues** tab is empty
for now; **Setup** renames it, changes the root, adds and removes issue sources, and removes it.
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
