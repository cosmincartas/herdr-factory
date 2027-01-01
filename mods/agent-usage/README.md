# Agent Usage

A floating window with how much of your plan limits Claude, Codex and Copilot have used, and when each resets.
Open it from the command palette: **Agent Usage** (search "usage", "limits", "quota").

- **Claude:** 5-hour session, weekly (all models), weekly Fable / Opus / Sonnet when your plan has them (and any other per-model window the API reports), and extra usage when it is on.
- **Codex:** 5-hour and weekly windows, and credits when you have them.
- **Copilot:** premium requests per month (Free plan: chat and completions), and which quotas are unlimited.

Bars turn amber at 60 %, orange at 80 % and red at 95 %. Hover a row for exact numbers and the reset time.
The window refreshes when it opens and every 5 minutes while open; `r` refreshes now, `Esc` closes.
Command for `keys.json` or `herdr-app do`: `agent-usage.refresh`.

## How it works

`helper/usage.ts`, built to `helper/usage.mjs` (Node 18+, no dependencies), asks each provider with the login its CLI already has, and
writes `~/.local/state/herdr-usage/usage.json`; the view watches that folder. Tokens go only to their own
provider and are never written out.

| Provider | Endpoint | Login read |
|---|---|---|
| Claude | `api.anthropic.com/api/oauth/usage` | `~/.claude/.credentials.json` (`CLAUDE_CONFIG_DIR`), macOS Keychain "Claude Code-credentials" |
| Codex | `chatgpt.com/backend-api/wham/usage` | `~/.codex/auth.json` (`CODEX_HOME`) |
| Copilot | `api.github.com/copilot_internal/user` | `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`, else `gh auth token` |

If the Codex call fails, it shows the `rate_limits` from the newest Codex session file instead, marked as such.

```sh
node ~/.config/herdr-app/mods/agent-usage/helper/usage.mjs [--print] [--out <file>] [--only claude,codex,copilot]
node --test test        # the response parsers
```

## Known gaps

- These endpoints are undocumented and can change; a provider then shows its error instead of bars.
- An expired Claude or Codex login isn't refreshed here (that would rotate the CLI's token): start the CLI once.
- Copilot needs a GitHub token that can see the account's Copilot seat; `gh`'s login normally can.
