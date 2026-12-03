# Agent observability POC: session analyzer

Read-only POC for [agent-observability.md](../agent-observability.md). Node script, no dependencies.

```sh
node analyze-session.mjs <session-id | file.jsonl | tNN> [--tree] [--json]
```

- Finds the session under `~/.claude/projects`, `~/.codex/sessions` or `~/.pi/agent/sessions`.
- `tNN` resolves an hc terminal through the acp-view SessionStart map (Claude only).
- `--tree` adds hc children (`hc get` `parent`). Claude children link exactly (SessionStart map). Codex and Pi children are inferred from cwd + first session start after the terminal was created, one session per terminal.
- Time model: active = harness turn time (Claude `turn_duration`, Codex `task_complete`, Pi prompt→last activity); tools = union of top-level tool call intervals; model = active − tools; waiting = wall − active.

Known gaps:
- Claude REPL mode records nested calls (`↳`) without their own durations; the wait shows up on `Poll`.
- Waiting on the user inside a turn (AskUserQuestion, permission prompts) is counted as tool time.
- Subagent time (Pi `Agent`, Claude Task) is a single tool interval; the subagent's own sessions are only expanded for Claude (`subagents/`).
- Codex/Pi linking is inferred; the brief's start-hook registration would make it exact.

`samples/` holds reports generated on 2026-11-30.
