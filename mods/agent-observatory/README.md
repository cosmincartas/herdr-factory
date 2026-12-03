# Agent Observatory (spike)

A floating window that shows where your Claude Code, Codex and Pi sessions spend their time.
Open it from the command palette: **Agent Observatory**.

- **Worktrees:** active time per worktree, split into model / tools / waiting on you, with cost and alerts. A child agent counts under its root session's worktree.
- **Run trees:** hc terminals nested by `parent`, on one timeline (idle stretches shortened). Click a live terminal to peek at it.
- **Sessions:** one session in depth: turns, tool time, shell commands, slowest calls, alerts.
- **Hotspots:** alerts and the slowest calls across all sessions.
- **Lifecycle:** `docs/context-engineering/<subject>/` stages and the sessions that wrote them.

Keys inside the window: `1`–`5` switch views, `r` refreshes, `Esc` closes. Commands for `keys.json` or `herdr-app do`:
`agent-observatory.wt|tree|sess|hot|life|refresh`.

## How it works

`helper/snapshot.mjs` (Node, no dependencies) reads the last 7 days of session files
(`~/.claude/projects`, `~/.codex/sessions`, `~/.pi/agent/sessions`), `hc ls/get`, and the acp-view
SessionStart map, then writes `~/.local/state/herdr-observatory/summary.json`. The view runs it when the
snapshot is older than 5 minutes or on Refresh, and redraws when the file changes.
`helper/analyze.mjs` is the session parser from the exploration POC.

```sh
node helper/snapshot.mjs [--days 7] [--max 60] [--out <file>]
```

## Known gaps

- Codex and Pi children are linked to their session by folder + start time (inferred); Claude ones exactly.
- Calls nested in Claude's REPL mode have no timing of their own.
- Waiting on you inside a turn is detected only from `AskUserQuestion`.
- The Claude terminal map keeps only the latest session per terminal.
