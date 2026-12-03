---
schema_version: 1
artifact: technical-exploration
subject: "agent-observability"
repository_baseline: "2920b92"
created: "2026-11-30"
updated: "2026-11-30"
---

# Agent Observability Technical Exploration

## Question

How can a Herdr mod in this repository show what coding agents are doing across the task lifecycle (intent, spec, plan, implementation, review)? It should cover tool calls, time spent, and where the time goes. It must correlate agents that one orchestrator starts through `hc`, even when they run different harnesses.

Depth: proposed architecture and approach, with candidate designs. No specification or plan.

**Scope (user decision):** track three coding agents only: **Claude Code, Codex and Pi.** Other programs appear as nodes in the terminal tree but are not analyzed.

## Findings

### Lifecycle evidence

- Every phase skill writes to `docs/context-engineering/<subject>/`: `intent.md`, optional `overview.md` and `slices/`, `spec.md`, `plan.md`, and `tasks.md`. Each file is linked to the one before by a SHA-256 hash in its frontmatter (`intent_sha256`, `spec_sha256`). **Confirmed** (`~/.claude/skills/*/SKILL.md`, `docs/context-engineering/automatic-port-forwarding/spec.md`).
- Implementation and review leave weak traces. `tasks.md` is written only after the review gate passes. **Confirmed** (`~/.claude/skills/sdd-cc/SKILL.md`).
- The branch name matches the subject in practice: `feat/automatic-port-forwarding` ↔ `docs/context-engineering/automatic-port-forwarding/`. **Confirmed** for one subject.

### Per-call data in each harness's own logs

| Harness | Session log | Tool calls | Tokens and cost | Folder and branch |
|---|---|---|---|---|
| Claude Code 2.1.332 | `~/.claude/projects/<cwd-slug>/<session>.jsonl`; subagents in `<session>/subagents/agent-*.jsonl` with `.meta.json` (`agentType`, `toolUseId`, `model`) | `tool_use` / `tool_result` with timestamps | `message.usage` per response | Folder from the directory name |
| Codex 0.146.0 | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | `function_call`, `custom_tool_call` and their outputs, each with `timestamp` and `call_id` | `token_count` events | `session_meta.cwd`, `git.branch`, `git.commit_hash` |
| Pi 1.7.0 | `~/.pi/agent/sessions/<cwd-slug>/<ts>_<id>.jsonl` | `toolCall` blocks; `toolResult` with `toolCallId`, `toolName`, `isError`, `timestamp` | `usage` including `cost` per assistant message | `session.cwd` |

All three are **confirmed** on this machine. None of the formats is a documented, stable interface.

Tool time is approximately result timestamp − call timestamp. Model time is roughly the gap between a tool result (or user message) and the next assistant message. Both are **inferred**.

### Telemetry

- **Claude Code OpenTelemetry logs** emit `tool_result` with `duration_ms`, `success` and `error_type`. They also emit `api_request` events with duration and cost. Each event carries `session.id`, `prompt.id` and keys from `OTEL_RESOURCE_ATTRIBUTES` [1].
  - **Confirmed in the spike:** `api_request` 7562 ms and `tool_result` Bash 349 ms under one `prompt.id`; the custom attribute `spike.trace` appeared on every event.
- **Claude Code traces (beta)** add a `claude_code.tool.blocked_on_user` span [1], seen in the spike. But turning them on **disables Code Mode**, which this user has enabled.
  - Message seen in the spike: "Code Mode (experimental) isn't available: OpenTelemetry tracing is on…".
  - Each prompt starts a new trace, so group by `session.id`, not trace ID.
- **Codex** has `[otel]` settings in `config.toml`: a log exporter, a trace exporter, `span_attributes` and `tracestate` [5][6].
  - Whether it reads `OTEL_RESOURCE_ATTRIBUTES` from its environment is **unknown**.
- **Pi:** no OpenTelemetry export found. **Unknown.**

### Correlation: the spike (executed 2026-11-30, Claude orchestrator `t1k`)

- **The parent tree works for every harness.** `hc` records `parent` for every terminal, and every child got the orchestrator as its parent: the sh probe, the Claude, Codex and Pi agents. **Confirmed.**
- **No caller environment reaches a child.** hc-core starts each terminal with its own environment, adding `HC_TERMINAL_ID`, `HC_SCOPE` and `HC_TERMINAL_SOCKET`. A marker variable and `TRACEPARENT` from the orchestrator were missing in the children. **Confirmed.**
  - The same cause made `pi` fail to start: the core's PATH doesn't include its install.
- **`HC_SCOPE` can't group a run:** it differs in every terminal. **Confirmed.**
- **Interactive Claude ignores an inbound `TRACEPARENT`** [1]. So W3C trace propagation can't link hc-started agents.
- **Claude Code strips `OTEL_RESOURCE_ATTRIBUTES` from its Bash tool's environment.** **Confirmed.**
- **Terminal → Claude session already works.** `mods/acp-view/hooks/session-start.sh` wrote `t1n.json` with the session ID and transcript path. **Confirmed.**
- **Labels from the app are not inherited.** Terminals started through `hc` have no `herdr.space` or `herdr.tab`; only the display label `where` is copied from the parent. **Confirmed.**
- **hc's `cwd` is the launch folder.** `t1j` was launched in `~/work/software/helix` while its agent works in `herdr-factory`. **Confirmed.**
- **Children end with their parent by default.** Killing `t1k` ended all of them. **Confirmed.**
- **Not completed:** Codex blocked on its directory-trust prompt (a `-c` trust override did not skip it). Pi stopped with `refresh_token_expired`.

## Shared Foundation: Correlation and Grouping

Both candidates use this foundation. Neither depends on passing a parent session ID or trace ID through the environment, because the spike showed it can't be done.

```mermaid
flowchart TB
  subgraph HC["herdr-core: existing"]
    R["root terminal<br/>(herdr.space label)"] -->|parent| C1["child t1n<br/>claude"]
    R -->|parent| C2["child t1s<br/>codex"]
    R -->|parent| C3["child t1t<br/>pi"]
  end
  REG["Registration: new<br/>Claude SessionStart hook<br/>codex/pi launcher wrapper"] -->|"terminal, harness, session_id,<br/>log path, cwd, started_ms"| SES[("sessions.jsonl")]
  EDGE["Edge labeler: new<br/>Claude PostToolUse on 'hc run'"] -->|"hc label child<br/>parent.session, parent.tool_use, run"| HC
  REC["Recorder: new<br/>follows hc events"] -->|"terminals, parent links,<br/>status changes"| TER[("terminals.jsonl")]
  HC --> REC
```

1. **Tree: hc `parent` (existing).** Links every harness the same way. A **Recorder** (new) follows `hc events` and saves each terminal's address, `created_ms`, `parent`, labels and status changes. Without it, the links are lost when a terminal is removed (`--rm`, `hc rm`, shepherd cleanup). Keep records by `address` + `created_ms`.
2. **Registration (new):** one record per agent session: `{terminal, harness, session_id, log_path, cwd, started_ms}`.
   - **Claude:** a SessionStart hook modelled on `mods/acp-view/hooks/session-start.sh`, but appending instead of overwriting, so `/clear` and `/resume` keep their history.
   - **Codex and Pi:** a launcher wrapper (`hc-agent codex|pi …`, new) does four things:
     - records `HC_TERMINAL_ID` and the start time;
     - runs the harness with the user's PATH;
     - sets `OTEL_RESOURCE_ATTRIBUTES=hc.terminal=$HC_TERMINAL_ID`;
     - finds the session file the harness creates.
   - Launch through hc templates so `shepherd` roles use the wrapper.
3. **Edge labeler (new, Claude parents only):** a `PostToolUse` hook on Bash commands that contain `hc run`. It reads the child's address from the command's JSON output, then runs `hc label <child> parent.session=… parent.tool_use=… run=…`. This records which tool call, and so which lifecycle phase, started the child. Codex and Pi parents fall back to the tree.
4. **Run ID:** set once on the root (`hc label <root> run=<id>`), or use the lifecycle subject. Descendants get it from the edge label or by walking the tree.

**Grouping rules**

1. Find the root by walking `parent` up to a terminal with no parent or a non-agent parent.
2. **The group is the root's worktree.** Take it from the `herdr.space` label → `spaces()` `folder` and `branch`. Otherwise use the folder from registration, resolved with `git rev-parse --show-toplevel`. Never use hc's `cwd`.
3. Descendants inherit the root's group, wherever their own folder is.
4. Orphans (no known parent) are grouped by their own session folder.
5. A child working in another worktree stays under its parent and is marked "cross-worktree".
6. Worktrees nest under their repo via `git rev-parse --git-common-dir`.
7. Branch ↔ `docs/context-engineering/<subject>/` links a group to its lifecycle artifacts and current phase.

**Time categories per agent:**
- **Model:** API request time.
- **Tool:** time per tool name.
- **Blocked on you:** hc `blocked` status, which Herdr's Claude hook sets on `PermissionRequest`.
- **Idle:** the rest of the agent's lifetime.

## Repository Impact

- **Entry points:**
  - New `mods/agent-observatory/`: `mod.json` with a palette entry, as `mods/port-forward/mod.json` does; `main.js` for the dashboard view.
  - A Node helper beside it, like `mods/acp-view/bridge/`, for the recorder, adapters and aggregator. It runs in an hc terminal with no pane, as the acp-view bridge does.
  - `layouts/herdr-factory.json` is unchanged if the dashboard opens as a tab or window.
- **Contracts and data:**
  - New append-only files in `~/.local/state/herdr-observatory/`: `terminals.jsonl`, `sessions.jsonl`, and (Candidate B) `otel-logs.jsonl`.
  - A derived `summary.json`, which the mod reads with `readTextFile` and refreshes with `watchFolder`.
  - The new hc label keys: `parent.session`, `parent.tool_use`, `run`.
- **Dependencies and operations:**
  - **Herdr limits** (`~/.config/herdr-app/AGENTS.md`): mods have no sockets, no Node APIs and no `setTimeout`, and `exec` stops after at most 10 minutes. So the recorder must be a long-lived external process.
  - **Install:** `install.sh` links the wrapper into `~/.local/bin` (it already does this for `herdr-explorer`). Every `mods/*/` folder is already linked.
  - **Outside this repo:**
    - `~/.claude/settings.json` hooks: SessionStart and PostToolUse, plus the OTel env vars in Candidate B;
    - hc templates in `~/.config/herdr-core/templates`;
    - for Candidate B, an `[otel]` section in `~/.codex/config.toml`.
  - Herdr manages `~/.claude/hooks/herdr-agent-state.sh`. Add new hooks beside it, never inside.
- **Tests and verification:**
  - `tests/agent-observatory/` in the style of `tests/port-forward/`;
  - fixture session logs for each of the three harnesses;
  - a fake `hc events` stream;
  - `herdr-app check mods/agent-observatory`.
- **Security and migration:**
  - Session logs contain prompts, commands and file contents. The aggregator stores only derived fields: tool name, timings, tokens, cost and IDs.
  - Keep any OTLP endpoint on `127.0.0.1`. Port 4318 is already taken by Docker on this machine.
  - Log formats can change with any harness update. Each adapter checks the format version and reports "unparsed" instead of guessing.

## Candidate Designs

**Framing source:** the user's requests in this conversation (lifecycle analysis; an observability dashboard of tool calls and time; correlation across harnesses; grouping by worktree or parent terminal; Claude Code, Codex and Pi only).

### Candidate A: Transcript-first

- **Key decision:** per-call data comes from each harness's own session log. Telemetry export is not used.

```mermaid
flowchart LR
  HC["herdr-core<br/>hc events"] --> REC["Recorder: new"]
  HOOK["Registration hook + wrapper: new"] --> SES[("sessions.jsonl")]
  REC --> TER[("terminals.jsonl")]
  CL[("~/.claude/projects/*.jsonl<br/>+ subagents/")] --> AD["Ingest adapters: new<br/>claude, codex, pi"]
  CX[("~/.codex/sessions/rollout-*.jsonl")] --> AD
  PI[("~/.pi/agent/sessions/*.jsonl")] --> AD
  SES --> AGG["Aggregator: new<br/>normalize, correlate, group"]
  TER --> AGG
  AD --> AGG
  DOCS[("docs/context-engineering/subject/")] --> AGG
  AGG --> SUM[("summary.json")]
  SUM --> MOD["Dashboard mod: new<br/>mods/agent-observatory"]
```

- **Responsibilities:**
  - **Recorder:** saves the hc tree and status changes.
  - **Registration hook and wrapper:** map terminal → session → log path.
  - **Ingest adapters:** one per harness; turn its log into model, tool and turn records.
  - **Aggregator:** correlates the records with the tree, applies the grouping rules, attaches lifecycle artifacts, and writes `summary.json`.
  - **Dashboard mod:** renders the result.
- **Flow:**
  1. Agent starts.
  2. Registration appends to `sessions.jsonl`, and the recorder sees the new terminal and its parent.
  3. The agent writes its session log.
  4. The aggregator reads only the new part of each registered log and updates `summary.json`.
  5. The mod's `watchFolder` fires and it redraws.
- **Constraint fit:** fits all of Herdr's mod limits. Covers all three harnesses the same way. Fills in history from before installation. Leaves Code Mode on.
  - **Strains:** timings are estimated from timestamps, and three undocumented formats must be followed.
- **Strongest advantage:** one approach for all three harnesses, including Pi. No extra daemon beyond the recorder, no telemetry setup, and existing history shows up on day one.
- **Strongest disadvantage:** depends on undocumented log formats, and durations are estimates (no exact `duration_ms`).

### Candidate B: OTel-first, with a Pi fallback

- **Key decision:** per-call data comes from OpenTelemetry log events received by a local collector. Pi, which has no known exporter, falls back to its session log.

```mermaid
flowchart LR
  HC["herdr-core<br/>hc events"] --> REC["Recorder: new"]
  WRAP["Wrapper sets OTEL_RESOURCE_ATTRIBUTES<br/>hc.terminal: new"] --> CLA["Claude Code<br/>OTel logs"]
  WRAP --> CDX["Codex<br/>[otel] exporter"]
  CLA -->|OTLP| COL["Local collector: new<br/>OTLP to file"]
  CDX -->|OTLP| COL
  PIS[("~/.pi/agent/sessions<br/>no OTel known")] --> AD["Pi adapter: new"]
  COL --> EV[("otel-logs.jsonl")]
  REC --> TER[("terminals.jsonl")]
  EV --> AGG["Aggregator: new"]
  TER --> AGG
  AD --> AGG
  AGG --> SUM[("summary.json")]
  SUM --> MOD["Dashboard mod: new<br/>mods/agent-observatory"]
```

- **Responsibilities:**
  - **Wrapper:** stamps each agent's telemetry with `hc.terminal`.
  - **Local collector:** receives OTLP over HTTP and appends to `otel-logs.jsonl`.
  - **Pi adapter:** parses Pi's session log.
  - **Recorder, aggregator and dashboard mod:** as in A.
- **Flow:**
  1. Agent starts through the wrapper.
  2. Claude and Codex export their log events to the collector, tagged with `hc.terminal`; Pi writes its session log.
  3. The aggregator joins events to terminals by `hc.terminal` and writes `summary.json`.
  4. The mod redraws.
- **Constraint fit:** exact, documented durations and costs for Claude Code. Logs-only export keeps Code Mode on.
  - **Strains:** one more always-running process. Global telemetry settings in two harnesses. Codex's response to `OTEL_RESOURCE_ATTRIBUTES` is unverified. Pi still needs a log parser. Nothing from before installation.
- **Strongest advantage:** exact `duration_ms`, `success`, `error_type` and cost from a documented interface, with `prompt.id` correlation.
- **Strongest disadvantage:** two data paths (OTel, plus a parser for Pi), an extra daemon, and no history.

### Comparison

| Candidate | Key decision | Constraint fit | New components | Strongest advantage | Strongest disadvantage |
|---|---|---|---|---|---|
| A: Transcript-first | Per-call data from session logs | All three harnesses the same way; Code Mode kept | Recorder, registration hook and wrapper, edge labeler, 3 adapters, aggregator, mod | Uniform, history from day one, no telemetry setup | Undocumented formats; estimated durations |
| B: OTel-first | Per-call data from OTLP log events | Exact timings for Claude; Pi and probably Codex need extra handling | A's components minus 2 adapters, plus collector and OTel config | Documented, exact timings and cost | Extra daemon, two data paths, no history |

**Recommendation: Candidate A.**
- It is the only one that treats Claude, Codex and Pi the same today.
- It shows existing history immediately, needs no global telemetry setup, and keeps Code Mode on.
- The shared foundation keeps B open: adding an OTel source for Claude later only adds an input to the aggregator.
- Estimated timings are good enough to answer "where does the time go".

You decide; I can draft further candidates.

## Dashboard Views (both candidates)

- **By worktree:** repo → worktree/branch → agent tree. Each agent shows its harness, current status, and a bar split into model / tool / blocked / idle time. Each worktree shows its lifecycle phase from its artifacts.
- **By terminal tree:** the same data without grouping, to follow one orchestration across worktrees.
- **Hotspots:** the tools with the most time and the most calls, per harness and per worktree; error rate; the longest single calls.
- **Session detail:** a timeline of one agent's turns, with tool calls and their durations, and links to the child terminals each call started.
- **Placement:** a full tab (`tab.new {mod}`) or a kept window from a palette entry. The 268 px side panel is too narrow.

## Example

The correlation spike was **executed** on 2026-11-30 (see Findings).
- Reports, scripts and captured OTLP payloads are in `/private/tmp/claude-501/-Users-cosmincartas-work-projects-herdr-factory/726e88fe-044b-44ee-8604-3570a535c7d5/scratchpad/hc-spike`. That location is temporary.
- No dashboard code was written or run.

## Unknowns

- **Codex:** when its session file appears relative to its terminal start, and whether it honors `OTEL_RESOURCE_ATTRIBUTES`. A rerun needs this repo trusted in Codex.
- **Pi:** when its session file appears with an hc parent. A rerun needs Pi logged in again.
- **Edge labeler in Code Mode:** whether `PostToolUse` fires for Bash calls made inside the REPL tool, and sees their output.
- **Terminal ID reuse:** whether IDs are reused after an hc server restart.
- **Remote children:** whether `hc run --on <machine>` children keep their parent link, and how to collect their session logs. No machines are configured here.
- **Log format stability** for each of the three harnesses across updates.
- **Mod rendering cost:** gpui-kit has no chart library; bars drawn with `div`s are expected to be cheap. Inferred.

## Sources

1. Claude Code: Monitoring (events, attributes, traces, `TRACEPARENT`). https://code.claude.com/docs/en/monitoring-usage
2. Claude Code: Hooks (`PostToolUse` `duration_ms`, `SubagentStart`/`SubagentStop`). https://code.claude.com/docs/en/hooks
3. Claude Code: Environment variables (`CLAUDE_CODE_PROPAGATE_TRACEPARENT`). https://code.claude.com/docs/en/env-vars
4. Claude Agent SDK: Observability (signals and enable switches). https://code.claude.com/docs/en/agent-sdk/observability
5. OpenAI Codex: `OtelConfigToml`. https://github.com/openai/codex/blob/main/codex-rs/config/src/types.rs
6. OpenAI Codex: OTel README. https://github.com/openai/codex/blob/main/codex-rs/otel/README.md
7. Herdr: `~/.config/herdr-app/AGENTS.md` and `herdr.d.ts` (local, rewritten by the app on start).

Research date: 2026-11-30. No independent benchmarks apply; performance claims here are inferences.

## Suggested Next Step

Two short spikes before any delivery work. They are recommendations, not commitments:

1. Rerun the Codex and Pi children once Codex trusts the repo and Pi is logged in. Confirm when their session files appear, so registration can find them.
2. Run Candidate A's Claude adapter over the existing `~/.claude/projects` logs, read-only, to see whether the time breakdown is useful.

If both hold, use `sdlc` (intent → spec → plan) for `mods/agent-observatory`.
