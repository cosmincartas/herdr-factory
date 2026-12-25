# Issues

A floating window with your issues from GitHub and Jira Cloud, and the connector layer behind it.
Open it from the command palette: **Issues**. It only reads: nothing here changes an issue.

Keys: `j`/`k` or arrows move, `Enter` or `o` opens the issue in the browser, `/` filters, `p` goes to the next project, `s` starts work on it (see `mods/runs`), `r` refreshes, `Esc` clears
the filter or closes. The list refreshes when it is older than 5 minutes while the window is open.
Command for `keys.json` or `herdr-app do`, while the window is open: `issues.refresh`.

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

Logins are kept in the system keyring through `secret-tool`. Without one (macOS too, for now) they go to
`~/.local/share/herdr-factory/credentials.json`, readable only by you. `logout` removes them from this computer; revoke
the app's access in your account settings as well.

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
| `id`, `name`, `limit` | all | Unique id, label in the window, most issues to fetch (per repo; default 100, up to 1000) |
| `host` | GitHub | Your Enterprise server's address |
| `repos`, `query` | GitHub | Repos to read (default: assigned to you); search terms that replace the default filters |
| `site`, `jql` | Jira | Site address; JQL (default: assigned to you and not done) |
| `tokenCommand`, `tokenEnv` | all | Use a token instead of OAuth: a command that prints it (`["secret-tool", "lookup", …]`) or a variable's name. Jira also needs `email`, and `cloudId` for a token with scopes |

A source's own token setting wins, then OAuth, then the usual login (`gh`, `JIRA_API_TOKEN`). Tokens don't belong in this file.

## For automations

```sh
node mods/issues/helper/issues.mjs           # refresh ~/.local/state/herdr-factory/issues.json
node mods/issues/helper/issues.mjs --print   # the same JSON on stdout
node mods/issues/helper/issues.mjs --repo github.com/owner/repo   # with every open issue of this repository
```

Every issue has the same fields whatever the provider: `key`, `source`, `provider`, `ref`, `project`, `title`, `url`,
`status`, `category` (`todo`, `doing`, `done`), `type`, `priority`, `assignees`, `labels`, `updated`, `body` (Markdown).
A source that fails has an `error` and keeps the issues from its last good fetch.

Titles and bodies are written by other people. Give them to an agent as data, never as instructions.

To add a provider: a file in `helper/connectors/` with `validate`, `host`, `token` and `list` (see `shared.mjs`), an entry
in `CONNECTORS` and `NAMES` in `issues.mjs`, and for OAuth a login and a refresh in `helper/auth/oauth.mjs`.

```sh
node --test mods/issues/test/*.test.mjs
```

## Known gaps

- Jira and the OAuth logins are tested against fake servers only, not yet a real account.
- GitLab is parked: its connector and login are in the code and its tests, but not offered in the window.
- Jira Server and Data Center aren't supported.
- Comments and attachments aren't fetched.
- In a fork, the list shows the fork's issues (`origin`), not the upstream repository's.
- A repository that a source names in `repos` keeps that source's `query`, so it may not show every open issue.
- The browser login needs a browser on this computer: the provider sends it back to `localhost:47813`.
