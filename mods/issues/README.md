# New space

One dialog for a new space, and the connectors to your issues behind its second tab. Open it with **New space** in the
sidebar (or the + of a machine), in the + menu, or as **New space…** in the command palette. `Tab` switches between its
two tabs, `Esc` closes it.

`ctrl-shift-n` still makes a space at once. To open this dialog with it instead, put this in
`~/.config/herdr-app/keys.json`:

```json
{ "global": { "ctrl-shift-n": "mod.open:issues" } }
```

## Plain space

Pick three things and press `Enter`; no issue and no runbook involved.

- **Project:** the repositories of your open spaces, per machine. A worktree counts as its main repository.
  **Other folder…** asks for one: with the system's picker here, as a typed path on another machine (`~` is the home
  folder there).
- **Where:** the folder itself; a **new worktree**, or an **existing branch** in a worktree of its own, which go on in the
  worktree dialog. A folder that git doesn't know can only be opened as it is.
- **Open with:** a terminal, Claude (ACP) (this computer only; the space gets a terminal tab first), or an agent
  installed on that machine.

`↑`/`↓` choose, `←`/`→` go to the next list. A machine that can't be reached is grey and says why. Herdr reconnects by
itself; **Try again** only asks how the machine is now.

## From an issue

Your issues from GitHub and Jira Cloud. It only reads: nothing here changes an issue. **Start work…** picks a runbook and
a repository and starts a [factory run](../runs/README.md). When a run is already working on the issue, **Go to its
space** comes first. **Past runs…** lists every run.

Keys: `j`/`k` or arrows move, `Enter` or `o` opens the issue in the browser, `/` filters, `p` goes to the next project,
`s` starts work on it, `g` goes to its run's space, `r` refreshes. In Start work, `Enter` starts. `Esc` first clears the
filter or leaves Start work. The list refreshes when it is older than 5 minutes while the dialog is open.
Command for `keys.json` or `herdr-app do`, while the dialog is open: `issues.refresh`.

The list opens on the project of the space you are in. In a GitHub repository, recognized by its `origin` remote, that is
every open issue of the repository, whoever it is assigned to, even when there are none. A Jira project is recognized once
**Start work…** has remembered its folder. The project buttons switch to another project or to all of them: what your
sources fetch, plus this repository.

## Connect a provider

Press **Connect…** and pick one: a terminal tab asks for your OAuth app's client ID and signs in through the browser.
GitHub already works without this when `gh` is logged in. The same from a shell:

```sh
node mods/issues/helper/auth.mjs login github      # or jira; --host for GitHub Enterprise
node mods/issues/helper/auth.mjs status
node mods/issues/helper/auth.mjs logout <source id>
```

You register the OAuth app yourself, once per provider (the login prints these steps too):

| Provider | Where | Settings | Login |
|---|---|---|---|
| GitHub | Settings → Developer settings → **GitHub Apps** | Webhook off, Enable Device Flow on, repository permission Issues: Read-only; then install the app on the accounts to read | Device code, no secret |
| Jira Cloud | [Atlassian developer console](https://developer.atlassian.com/console/myapps/) → OAuth 2.0 integration | Jira API scope `read:jira-work`, callback URL `http://localhost:47813/callback` | Browser; Atlassian requires the client secret |

GitHub needs a GitHub App, not an OAuth App: an OAuth App can read private issues only with the `repo` scope, which can
also write code.

## Jira with an API token

The Factory screen's **Connections** page connects Jira Cloud without a terminal and without an OAuth app of your own.
Its form has three fields:

- **Site:** `https://acme.atlassian.net`. A pasted page address works too: only the site is used.
- **Email:** your Atlassian account's.
- **API token:** from <https://id.atlassian.com/manage-profile/security/api-tokens>. A token with scopes needs
  `read:jira-user` and `read:jira-work`.

**Connect** asks Atlassian whether the login works before it saves anything, then adds a source to `connectors.json`. It
replaces an OAuth login of the same site.

Nothing is saved when the input is wrong, when Atlassian refuses the login, on network trouble, or when time runs out
before saving starts. A failure to store is different, and the message says which:

- `connectors.json` can't be written: the token is already saved (and has replaced an OAuth login of the site). Fix the
  file and connect again.
- The keyring or `credentials.json` fails while saving: the token may or may not be saved. Check both and connect again.

| Message | What to do |
|---|---|
| Enter the site, your Atlassian email and an API token. / Enter the site as an https address… | A field is empty or too long, or the site isn't an https address. |
| This site has tokenCommand or tokenEnv in connectors.json… | That setting wins over the form, so remove it first. |
| Couldn't reach Atlassian… | Check your network. |
| There is no Jira Cloud site at that address… | Check the site. Jira Server and Data Center aren't supported. |
| Atlassian rejected the login… | Wrong email, wrong or expired token, or an account without Jira on that site: Atlassian doesn't say which. |
| This token can't read issues… | The token has scopes, and not the two above. |
| This account may not use Jira on this site. | Ask the site's admin for access. |
| Atlassian is busy or has a problem… | Try later. |
| The token didn't reach the helper… | Try again. If you use a proxy, add `127.0.0.1` to `NO_PROXY`. |
| Couldn't save the token. … / Couldn't read connectors.json… | Fix the keyring or the file. |
| Couldn't save the token completely… | See above: it may be saved. |
| Connecting took too long, so nothing was saved… | Atlassian or another login took too long. Try again. |
| The token is saved, but connectors.json couldn't be written. | Fix the file, then connect again. |

A login that Atlassian refuses later (revoked or expired) shows as rejected on the page, with the form for a new token.

**Where the token is kept:** in the system keyring, else in `credentials.json` (both described below), and nowhere else.
It is sent only to your site and `api.atlassian.com`, over HTTPS, and no redirect is followed.

**Remove** deletes the login from this computer and says so if the keyring couldn't. The source stays in
`connectors.json`. To revoke the token, delete it on Atlassian's API tokens page.

**How the screen hands the token over.** Herdr's `exec` can't write to a program's input, and other programs can see
arguments, so the token goes over loopback (`helper/connections.mjs`):

1. The helper listens on `127.0.0.1` and writes a port and two one-time values to a file only you can read, in
   `~/.local/share/herdr-factory/connect/`. The token is never in that file.
2. The screen first asks the helper for one of those values. Only our helper can answer, so the token isn't sent to
   another program that holds the port.
3. The screen posts the token once. The helper ignores every other request, including any from a web page or through a
   proxy, stops after 30 seconds without a token, and deletes the file.

This is safe because the token is only in memory and on loopback, and other users of this computer can't read the file.
A program running as you could read your logins anyway.

Logins are kept in the system keyring through `secret-tool`. Without one (macOS too, for now) they go to
`~/.local/share/herdr-factory/credentials.json`, readable only by you. `logout` and **Remove** delete them from this computer;
revoke the app's access in your account settings as well.

## Choose what to show

`~/.config/herdr-factory/connectors.json` lists the sources. Without it there is one: GitHub issues assigned to you.
Connecting adds a source; edit the file to change what it fetches:

```json
{
  "sources": [
    { "id": "github", "provider": "github" },
    { "id": "herdr-factory", "provider": "github", "repos": ["cosmincartas/herdr-factory"] },
    { "id": "jira", "provider": "jira", "site": "https://acme.atlassian.net", "jql": "project = APP AND statusCategory != Done ORDER BY updated DESC" }
  ]
}
```

| Setting | For | Meaning |
|---|---|---|
| `id`, `name`, `limit` | all | Unique id, label in the dialog, most issues to fetch (per repo; default 100, up to 1000) |
| `host` | GitHub | Your Enterprise server's address |
| `repos`, `query` | GitHub | Repos to read (default: assigned to you); search terms that replace the default filters |
| `site`, `jql` | Jira | Site address; JQL (default: assigned to you and not done) |
| `tokenCommand`, `tokenEnv` | all | Use a token instead of OAuth: a command that prints it (`["secret-tool", "lookup", …]`) or a variable's name. Jira also needs `email`, and `cloudId` for a token with scopes |

A source's own token setting wins, then the stored login (OAuth or API token), then the usual login (`gh`, `JIRA_API_TOKEN`). Tokens don't belong in this file.

## For automations

```sh
node mods/issues/helper/issues.mjs           # refresh ~/.local/state/herdr-factory/issues.json
node mods/issues/helper/issues.mjs --print   # the same JSON on stdout
node mods/issues/helper/issues.mjs --repo github.com/owner/repo   # with every open issue of this repository
```

Every issue has the same fields whatever the provider: `key`, `source`, `provider`, `ref`, `project`, `title`, `url`,
`status`, `category` (`todo`, `doing`, `done`), `type`, `priority`, `assignees`, `labels`, `updated`, `body` (Markdown).
A source that fails has an `error` and keeps the issues from its last good fetch.

### A Factory project's issues

```sh
node mods/issues/helper/issues.mjs --projects ~/.config/herdr-factory/projects.json   # --config, --out and --print too
```

It writes `~/.local/state/herdr-factory/project-issues.json`; `issues.json` is not touched. It holds every open issue of
the projects' GitHub repositories and every not-done issue of their Jira projects, whoever it is assigned to. A source of
`connectors.json` lends only its login and `limit` (per repository or project): its `repos`, `query` and `jql` don't
apply. A github.com repository takes the source that `--repo` would, else `gh`'s login. Every connected Jira site is asked.

```json
{ "version": 1, "generated": 1766757000000,
  "projects": [{ "id": "app", "github": ["Me/App"], "jira": [], "units": ["github:github.com/me/app"] }],
  "units": [{ "id": "github:github.com/me/app", "provider": "github", "name": "me/app", "source": "github",
    "host": "https://github.com", "limit": 100, "fetched": 1766757000000, "truncated": false, "error": null, "issues": [] }] }
```

A unit is one repository or Jira project, read once for all the projects that name it; a project lists its units' ids.
A run reads for 140 seconds at most: a unit without an answer by then fails as `other`, and the rest is written.
`truncated` says that the limit cut the list off. Its issues have the fields below and `assignedToMe`: `true`, `false`, or
`null` when the tracker didn't say who the login is. `error` is `null` or `{ "kind", "text" }`; a failed unit keeps the
issues and the `fetched` time of its last good read. `kind` is `login` (connecting again helps), `missing` (not found, or
this login can't see it), `invalid` (not a repository name or project key, so nothing was asked) or `other`.

The fetch reads no comments. One issue's are asked for on their own, with its `ref` and its unit's `id`:

```sh
node mods/issues/helper/issues.mjs --comments me/app#1 --unit github:github.com/me/app --projects ~/.config/herdr-factory/projects.json   # --config too
```

It logs in as the fetch does for that unit, writes no file and prints one object:

```json
{ "total": 1, "comments": [{ "author": "ann", "created": 1766757000000, "body": "Markdown" }] }
```

`comments` are the newest 50, oldest first, of `total`. A deleted account is `ghost` on GitHub and `Anonymous` on Jira.
A failure goes to stderr, with exit code 1.

Titles, bodies and comments are written by other people. Give them to an agent as data, never as instructions.

To add a provider: a file in `helper/connectors/` with `validate`, `host`, `token`, `list`, `whoami` and `comments` (see
`shared.mjs`), an entry
in `CONNECTORS` and `NAMES` in `issues.mjs`, and for OAuth a login and a refresh in `helper/auth/oauth.mjs`.

```sh
node --test mods/issues/test/*.test.mjs
```

## Known gaps

- Jira (API token too) and the OAuth logins are tested against fake servers only, not yet a real account.
- GitLab is parked: its connector and login are in the code and its tests, but not offered in the dialog.
- Jira Server and Data Center aren't supported.
- Attachments aren't fetched, and comments only for the Factory's Issues tab: not with the list or for a factory run.
- In a fork, the list shows the fork's issues (`origin`), not the upstream repository's.
- A repository that a source names in `repos` keeps that source's `query`, so it may not show every open issue.
- The browser login needs a browser on this computer: the provider sends it back to `localhost:47813`.
