# acp-view — Claude Code as rich text, in a pane of its own

An ACP pane runs Claude Code through the Agent Client Protocol (ACP) and draws
it natively. It isn't tied to a terminal: each pane owns one session in its
folder, a new one or any earlier Claude Code session there.

```
acp-view pane (GPUI mod) ──WebSocket (127.0.0.1, token)──▶ bridge/bridge.mjs ──Agent──────▶ bridge/acp-agent.mjs ──stdio ACP──▶ claude-agent-acp ──▶ Claude
                                                                                  └──▶ bridge/sdk-agent.mjs ──Agent SDK──▶ Claude   (off by default)
```

Claude and its bridge run on the machine of the pane's space. In a space of another machine:

```
here:    acp-view pane ──WebSocket (127.0.0.1, token)──▶ bridge/relay.mjs ══ssh -W══╗
there:   ╚══▶ bridge/bridge.mjs ──Agent──────▶ bridge/acp-agent.mjs ──stdio ACP──▶ claude-agent-acp ──▶ Claude
```

The files of `bridge/` are TypeScript (`bridge/*.ts`). The `.mjs` files above are what the build writes in `dist/` and
what runs.

## Use it

`ctrl-shift-a` (`"ctrl-shift-a": "mod.open:acp-view"` in `keys.json`, `global`) splits
the focused pane to the right with a new ACP pane, in that pane's folder (a mod
pane has none: then a terminal's in the same tab, then the space's folder).
It's an ordinary Herdr pane: zoom, move, close and split it like any other, and
it is saved with its tab.

In the pane's header:

- **+ New** ends the pane's session and starts a new one in the same folder.
- **Sessions** lists the earlier Claude Code sessions in the folder, newest
  first (from `~/.claude/projects`), and resumes the one you pick: same session id,
  same transcript file, so `claude --resume <id>` in a terminal picks up the turns
  taken here.

A session that is also open in a live Claude terminal is marked `open in tN` in
the list, and the pane shows a warning while it runs it. Both sides write the
same transcript, so take turns in only one of them, or the conversation splits.
That check uses `hooks/session-start.sh`, a Claude Code `SessionStart` hook
(registered in `~/.claude/settings.json`) that records which session each hc
terminal runs in `~/.local/state/herdr-acp-view/terminals/<HC_TERMINAL_ID>.json`.

## An hc agent: coordinating subagents

The bridge runs in an hc terminal (say `t5m`) with a pane in the ACP pane's tab.
That terminal is the session's hc address; the header shows it as a chip (click
it to focus that terminal). So the session works like a Claude terminal for hc:

- It is in the Agents sidebar, with status from OSC 7501 reports
  (`app=claude-acp`): `working` during a turn, `blocked` (kind `permission`,
  the tool's title as message) while a permission prompt is open, `blocked`
  (kind `question`) while Claude waits on an answer, `idle` after
  a turn, `error` when a turn fails. Herdr plays the sounds and notifications.
- Claude's tools inherit `HC_TERMINAL_ID`, so `hc run` from Claude starts
  sub-agents of this terminal, `hc wait --children` works, and the `shepherd`
  skill passes its preflight.
- Text typed into the terminal is a prompt: `hc send t5m "..."`, reports and
  notes from sub-agents, or a person after `hc attach t5m`. Text that arrives
  during a turn (or a permission prompt) waits, and goes as the next turn,
  joined. The pane shows these turns like its own.
- `hc interrupt t5m` (Esc) or Ctrl+C in the terminal stops the turn.
- The terminal shows a plain-text log of the conversation, so `hc read t5m`
  works. Permission prompts and questions are answered in the pane only.

## What it shows

- Markdown via `TextView.markdown` (headings, tables, lists, links), selectable, in a
  centered column of about 100 characters; diffs, diagrams and pictures may be wider.
  **Aa** in the header changes the text size (14, 15, 16, 18), in every ACP pane.
- Code blocks in read-only editors: syntax colors, the language, **Copy**, sideways
  scrolling for long lines. The editor has no TypeScript, so that uses JavaScript's colors.
- ```` ```mermaid ```` blocks → rendered by the bridge with beautiful-mermaid in the
  current theme's colors, flattened (CSS vars / color-mix → literals) and rasterized
  by resvg to PNG. Unsupported diagram types fall back to source + error.
- ```` ```html ```` blocks → drawn as native HTML text (`TextView.html`): headings,
  paragraphs, links, tables, lists, quotes, inline code. No CSS or scripts:
  `<style>`, `<script>`, `<svg>`, `<canvas>` and the like are left out; `<mark>`
  is unwrapped, `<hr>` and `<br>` become a rule and a break. **Source** shows the
  code, **Open** writes the page to `acp-view-assets/` and opens it in the browser.
  While the block is being
  written it shows as code.
- `![alt](src)` images — absolute, `~`, relative to the session folder, `file://`,
  `http(s)://` or `data:` — and ACP image blocks (e.g. Claude reading a PNG).
  Click a picture to open it with `xdg-open`.
- Tool calls as single quiet lines that open to cards (diffs open by default, as unified
  patches with tinted lines and `+12 −3` in the title), thoughts (collapsed), permission requests as buttons.
  Reads and searches in a row fold into one line ("Read 6 files, 3 searches");
  a click opens their cards. A failed one stays a card of its own (`logic/groups.ts`).
- A subagent's tool calls inside its own card (from `_meta.claudeCode.parentToolUseId`):
  closed, it shows the step count and the current step; open, every step and its report.
- The current plan, pinned above the message box: progress and the current step, or
  every step after a click. A finished plan goes away with the next message.
- Under each finished turn: its duration, tokens in (with the cached share) and out,
  and **Copy** for Claude's last reply as Markdown. Turns loaded from an earlier
  session have none: their timing isn't in the replay.
- Notices from Claude Code (hook messages, MCP servers that failed, model fallbacks) as
  colored banners (`session.notices` client capability).
- Claude's suggested next message as ghost text in the empty message box; Tab or a click
  takes it. Claude Code decides when to offer one, usually not in the first turns. It
  costs one more model request per turn, on the turn's prompt cache
  (`session.promptSuggestions` client capability); turn it off with
  `"promptSuggestionEnabled": false` in Claude Code's `settings.json`.
- In the header: how full the context window is (yellow from 70%, red from 90%; the
  numbers are in the tooltip) and the session's cost.
- Claude's questions (`AskUserQuestion`) as a form docked above the message
  box, one question per tab (✓ once answered): options as rows (● one,
  ☑ several, with their descriptions and previews), an **Other** box,
  **Skip**, **Back**/**Next**, and **Submit** on the last tab. Keys while the
  form has focus: 1–9 pick (a single choice moves on to the next tab), ←/→
  switch tabs, Enter goes to the next tab or submits, Esc skips; Enter in a
  text box does the same as Enter. The transcript keeps a card with the answers.
  `bridge/acp-agent.ts` advertises ACP form elicitation (`elicitation: { form: {} }`),
  which is what makes claude-agent-acp enable the tool; its questions arrive as
  `elicitation/create` and are parsed in `logic/questions.ts`. MCP servers' forms
  (text, number, boolean, enum fields) use the same panel.
- Mode chip under the message box (click cycles Manual → Accept edits → Plan → Auto →
  Bypass), colored by mode: red in Bypass. Stop.
- **Model** and **Effort** chips next to it: click one for a menu of what the session
  offers (ACP `configOptions`). A model
  switch can change the effort levels on offer; the chips show what the agent
  reports back. The pane remembers its picks (`config` in its store) and sends
  them again to each new session it starts: + New, a resumed session, or a
  restarted bridge. A pick the new session doesn't offer is skipped.
- Drop PNG/JPEG/GIF/WebP files on the pane to attach them to the next message, or paste
  an image from the clipboard into the message box. `clipboard-image.sh` saves it to
  `~/.local/state/herdr-acp-view/pasted/` (files older than two days are deleted at the next
  paste) with `wl-paste` (Wayland, package `wl-clipboard`), `xclip` (X11) or `osascript`
  (macOS). When the clipboard has text too, only the text is pasted.
- Type `/` for the session's slash commands (ACP `available_commands_update`:
  Claude Code's built-ins, skills, plugin and MCP commands), with argument hints
  and descriptions, filtered as you type the name (`logic/slash.ts`). ↑/↓ or
  Ctrl+P/Ctrl+N move, Tab or a click puts the name in the composer, Enter runs
  a command that takes no input (or whose whole name is typed) and completes
  the others, Esc closes. Each row says what it is: **Skill** (yours, a project's or
  a plugin's, custom commands included), **MCP** (a server's prompt) or **Claude Code**
  (its own, bundled skills such as `/code-review` included); a bare `/` lists them in
  that order. The adapter doesn't pass this on, so its side asks Claude Code itself
  when it starts (`bridge/commands.ts`, no model request). The list is what the agent offers, plus `/clear`:
  commands that only work in Claude Code's terminal UI (`/resume`, `/status`, …)
  aren't in it.
- Commands and skills of the session named in a message (`/code-review`, anywhere in it)
  are highlighted in the accent color: in the message box once a space follows the name
  (Backspace then deletes the name whole), and in sent messages. Other `/words`, such as
  paths, stay plain.
- `/clear` starts a new session in place of the current one; the old one stays in
  **Sessions**. The bridge does it, by asking its agent: the adapter refuses
  `/clear`, so it gets ACP `session/new` in the same process, then `session/close`
  for the old session; the Agent SDK runs Claude Code's own `/clear`. Unlike
  **+ New**, the bridge stays, so the hc address and the sub-agents do too, and so
  does the permission mode. It also works through the terminal (`hc send t5m
  "/clear"`), where it waits for a running turn; in the pane, stop the turn first.
  A `/clear` command of your own runs instead.

## The bridge and its lifetime

An hc terminal started by the pane (`hc run --bg --no-parent`, labels
`acp-view=<id>`, `herdr.space`, `herdr.tab`), with diagnostics in its log file.
A pane with no tab id gets a terminal without the Herdr labels: it has an hc
address but no pane, so it isn't in the Agents sidebar.

- The pane keeps its folder, session id and bridge info in its own
  `localStorage` (each pane gets a unique `id` prop), so a mod reload or an app
  restart reconnects and replays.
- A hidden tab keeps its pane and bridge running.
- Closing the pane ends the bridge 20 s later, unless a view reconnects; a turn
  or a permission prompt still running is let finish first. A pane closed while it
  is reconnecting opens a connection just to say so.
- A mod reload stops the old view without closing its WebSocket. Each pane
  sends a view id kept in its store (`view-id`), and the bridge drops an older
  connection with the same id, so a reload's leftover socket doesn't count as
  a view (before, the bridge then never ended after the pane closed). The
  bridge log records each view connecting and disconnecting.
- If the bridge is gone (closed, crashed, app restarted), the pane starts a new
  one and resumes its session.
- A bridge with no view for 30 minutes exits, but never during a turn, with a
  permission prompt open, with queued messages, or with live sub-agents (hc
  ends a terminal's children with it). Closing the pane also waits while
  sub-agents run, so an app quit doesn't end them.
- Closing the bridge's terminal pane ends the bridge (and its sub-agents); the
  ACP pane then starts a new one and resumes the session.
- `+ New` and resuming another session end the bridge, so its sub-agents end too.

Files: bridge info (`pid`, `port`, `token`) and logs in `~/.local/state/herdr-acp-view/`,
pictures in `~/.config/herdr-app/mods/acp-view-assets/` (content-named, safe to delete).
`node dist/mods/acp-view/bridge/sessions.mjs CWD` prints the session list the picker shows.

## Claude through the Agent SDK (off by default)

The bridge can run Claude through `@anthropic-ai/claude-agent-sdk` itself instead of through the adapter. Turn it on in
`~/.config/herdr-factory/factory.json` of the machine Claude runs on:

```json
{ "acpViewAgent": "sdk" }
```

Without the key, with `"adapter"`, with any other value or with a file that can't be read, the adapter runs, as before. A
bridge reads it once, at its start: the ones that run keep their agent, and the next one takes the change. In a space of
another machine that machine's setting counts. The bridge log says which agent it chose, and why.

The view and the wire are the same, and so is what it shows: the same cards (a subagent's steps inside its card, and
**Compact conversation** for `/compact` and for a compaction Claude Code starts itself), permission options, questions,
modes, config options and commands. `test/replay.test.mjs` plays one recorded session through both agents, and
`test/resume.test.mjs` resumes it through both; each fails on any difference it does not list. Without the adapter there are no `mcp`, `remote-control` and `plugin` commands and no
session title.

- **Resume:** the earlier messages come from the transcript, also those from before a compaction, and the session keeps
  its id and its file. As with the adapter, a compaction's summary shows as your message. Unlike with the adapter, a
  subagent's steps are in its card. A session that can't be resumed gives a notice and a new one.
- **`/clear`:** Claude Code's other names for it, `/reset` and `/new`, and `/clear` with a name, are `/clear` here: no
  line of their own in the pane, which turns them down while Claude works; typed into the terminal, they wait. A command
  that runs in the background survives it, and reports into the new conversation. What the old conversation still asks is
  withdrawn at the switch, and what the new one asks meanwhile shows once the switch is done. A message you send behind a
  `/clear` shows, and goes, in the new conversation once it is there. Typed into the terminal while only a subagent works,
  `/clear` keeps its place in the queue.
- **Claude's own turns:** when a background command or subagent ends, Claude may go on by itself. The header says
  Working and hc `working` until it is done, **Stop** ends it, and `/clear` and the timers above count it as a turn.
  Such a turn has no line under it (duration, tokens, **Copy**), and the pane sends no notification that it finished.
- **Messages during a turn** wait and go one at a time, each a turn of its own. The adapter hands them to Claude Code at
  once. What is typed into the terminal is still joined, but for a command of Claude Code's own (`/clear`, `/reset`,
  `/new`, `/compact`, `/context` and the others), which goes by itself.
- **Failures:** not logged in, an expired login, a usage limit or no network ends the turn with what happened and what to
  do, also when it makes a compaction fail, and a notice says when Claude Code keeps trying. When `claude` itself ends, in
  a turn or between turns, the pane says so, the bridge stays, and `claude` is started again in the same conversation: by
  your next message, or at once for one that still waited. After a start that failed, your message waits for the next
  try, and shows and goes when it succeeds; **Stop** drops a message sent from the pane. When a start or a restart fails,
  all that waited for it, also what you typed into the terminal, is shown above the error and not sent: send it again.
- **Artifacts:** Claude can publish a page to claude.ai, as in the terminal. Claude Code leaves these tools out under the
  SDK, so the bridge sets `CLAUDE_CODE_ARTIFACT=1`. It needs a claude.ai login on a paid plan. `"enableArtifact": false` in
  Claude Code's `settings.json` turns them off. The approval is the general one: it doesn't show the page.

What the SDK agent does is ported from `@agentclientprotocol/claude-agent-acp` 0.119.2 (Apache-2.0, Zed Industries), so a
new adapter version does not reach it. Left out of that adapter's handling:

- **Sessions:** rewind, fork, session titles, Remote Control.
- **Subagents and background work:** a subagent's text, task and progress messages, a list of background tasks, turns
  held open for them, steering a running turn. A permission of a background subagent that the person cancels is withdrawn,
  not denied.
- **Cards:** refinements while a tool's input still streams (the title is the general one until the input is whole),
  terminal output, git-patch diffs, memory recall and advisor cards, `_meta` (but for a subagent's steps and a question's
  choice).
- **Models and settings:** fuzzy matching of a pinned `model` setting (`availableModels` entries are matched as the
  adapter matches them; of the `setModel` at start, only the one for a pinned id of the allowlist is made), a model id
  that has no row, `CLAUDE_MODEL_CONFIG`, gateways and provider routes, a settings file edited during the session. The context window is
  taken to be 1M until a result has said the model's own; Claude Code is asked for it only after a resume.
- **Account and failures:** sign-in methods and status, quota and rate-limit reports, failure categories (the SDK agent
  has its own texts), the adapter's wording for a Claude Code that is too old.
- **Commands:** `/mcp`, `/plugin`, `/remote-control`, the adapter's Markdown for `/usage`, text beside a local command's
  output in a user message.
- **Old Claude Code:** the accounting for versions whose results don't name their message. Use 2.1.327 or newer.

As with the adapter:

- The steps of a subagent's own subagent show only after a resume.
- `hc send <terminal> /clear` from an agent's terminal arrives as the agent's message and clears nothing.
- A mode or model picked after your last message is not kept by a resume.
- After a resume, a background subagent that was stopped shows as completed, with Claude Code's note as its text.
- A message sent from the pane while Claude is first starting is not kept; one typed into the terminal is.

Where it differs on purpose, it asks or allows less than the adapter:

- After **Stop**, the stopped work's output is dropped from the moment of the stop (the adapter still shows it until it
  has said that the turn ended), and permission requests are denied, also those of a background subagent. This lasts until
  your next prompt is taken up, or until the stopped work has ended and Claude Code starts a model request that serves no
  stopped prompt, such as its follow-up when a background command ends: that shows and asks as usual. A call that the
  stopped work made stays denied. A Claude Code that doesn't say which prompts a request serves stays silent until your
  next prompt. After a Stop of work Claude started on its own, the SDK agent also waits for that work to end (the adapter
  doesn't).
- A permission answered after its turn ended, or asked for a call whose card has ended, allows nothing.
- A result that names only a prompt that was already answered ends no other prompt.
- A card that will get no result ends as failed more often; the adapter leaves some of them running.
- With auto mode and a model that Claude's list says nothing about, the mode is Manual, not Accept edits.

## In a space of another machine

**Claude (ACP)** in the + menu, `ctrl-shift-a` and New space start Claude on the machine of the space you are in, for
example `jarvis` in a space of `jarvis` that you see on your laptop: its files, its `claude` and login, its sessions,
and an hc address there (`jarvis/t5`), so sub-agents run there too. The header shows the machine before the folder.

It needs herdr-factory on both machines, at the same version, and what `port-forward` needs: an SSH machine from
`hc machine ls`, with a known host key and TCP forwarding allowed by its SSH server. It logs in with a key or an agent, or through
the login that `hc machine login` shares while hc is connected: that covers a password or a key's passphrase.

- Herdr draws a mod in the window that shows it, so the pane itself always runs here. A relay (`bridge/relay.ts`, in an
  hc terminal here without a pane, label `acp-view.relay`) passes its connection on through `ssh -W`. It ends
  a minute after its last view.
- While the machine can't be reached the pane says so and tries again; after a refused login only when you click
  **Try again**, because an SSH server may block a computer that keeps failing. It doesn't start another bridge. Claude goes on
  there: a turn is finished, and after 30 minutes without a view an idle bridge ends. The pane then resumes the session.
- Pictures are copied here as the messages that name them come in. Images you attach are sent along, at most 20 MB per message.
- Each window that shows the tab, such as Herdr on `jarvis` itself, joins the same bridge (label `acp-view.pane`).

## Fonts

`fonts/` has the two that Herdr lacks. It loads them at app start, so after adding or
changing one, restart Herdr (the terminals keep running).

- **Geist Prose**: Geist 1.10.0's Regular, Bold, Italic and Bold Italic under a name of
  their own. Herdr's own Geist has one weight, so bold and italic didn't show; the
  separate name keeps this out of the rest of the app. Not used when a layout or
  `settings.json` sets another `ui_font`.
- **DejaVu Sans Mono**: what TextView asks for to draw code on Linux. Without it, inline
  code and tool output fall back to a proportional font. This one has its real name, so
  Markdown code in other mods uses it too.

## Limits

- A machine added with `--via` has no SSH address, so Claude (ACP) can't be shown from there.
- Two windows that show the same pane share its session, but **+ New** and **Sessions** in one aren't
  followed by the other: it may resume the earlier session in a bridge of its own.
- Nothing locks a terminal running the same session (see the warning above).
- Herdr places the bridge's terminal pane in the tab itself; the mod doesn't
  choose where. Adoption turns on core keep, so a bridge killed by a signal
  leaves a shell in that pane.
- Bridges started before this change are detached: they keep working, without
  an hc address. To move a pane to an hc terminal and keep its session, stop
  its old bridge between turns (`kill <pid>` from its info file in
  `~/.local/state/herdr-acp-view/`): the pane starts a new bridge and resumes
  the session. `+ New` also works, with a new session.
- Tool output and diffs have no syntax colors (they are TextView's code blocks).
- `fs/*` and `terminal/*` client capabilities are off; Claude uses its own tools.
- In the + menu only in the `herdr-factory` layout: its `factory-tabs` opens
  `factory-new-menu` (clones of the shipped mods), whose **Claude (ACP)** opens a
  new tab with `tab.new {mod: "acp-view", props: {id, cwd, adoptTab: true}}`.
  A mod pane isn't told its tab, so that pane takes a tab whose only pane is an
  ACP pane and that no other ACP pane has claimed (`shared("acp-view.tabs")`),
  preferring the focused one, keeps it in its store, and only then starts the
  bridge. That bridge is **detached**: its hc terminal gets `acp-view.space` /
  `acp-view.tab` labels instead of `herdr.space` / `herdr.tab`, so Herdr gives
  it no pane and the tab holds only the ACP pane. Herdr's own agents list,
  tab status dots and agent count don't see it; the layout's `factory-side`
  (a clone of `sheet-side`) lists it under its tab from `terminals()`, with its
  sub-agents nested, and a click focuses the ACP pane (or peeks at the
  bridge when the pane is gone). The header's hc chip peeks at it too. The folder is the focused pane's, else a
  terminal's in that tab or space (space folders can be stale).
- Pinned: `@agentclientprotocol/claude-agent-acp@0.119.2`. Update in `bridge/package.json`, run `npm install --package-lock-only` there, then `npm run build` in the repository; the next pane that starts installs them, and the panes that run keep theirs.
- Packages: in `dist/mods/acp-view/`, where Herdr runs the bridge from (a build keeps them), `bridge/node_modules` is a link to `bridge/.packages/<time>-<pid>/node_modules`, a folder that one `npm ci` made (`bridge/packages.sh`, run at every start). An old folder stays while a bridge runs from it and goes at the next start after that. The SDK agent's Claude has no path of the bridge in its command line, so its bridge keeps a waiting shell that names the folder (`bridge/packages-hold.mjs`) while it runs. A failed install shows npm's reason in the pane, which tries again every few seconds; the full output is `bridge/.packages/npm.log`. To start over by hand, close the Claude (ACP) panes and remove `bridge/node_modules` and `bridge/.packages`.
- Claude Code: the bridge's agent runs your installed `claude` (`CLAUDE_CODE_EXECUTABLE` if set,
  else `claude` on `PATH`, else `~/.local/bin/claude`), so it updates with `claude update`.
  Without one, both agents use the CLI bundled with the SDK. The adapter needs Claude
  Code 2.1.327 or newer; an older installed one fails the session at start (set
  `CLAUDE_CODE_EXECUTABLE` to point elsewhere). The bridge log names the CLI it chose.

## How it is split

The bridge knows its agent only through `bridge/agent.ts`, which is types only: start or resume a session, send a
message, stop, answer a permission or a question, change mode, model and effort, clear, close, and the events that come
back. A few members are optional, for what only one agent needs, so the bridge never asks which one runs. It has two implementations, and `bridge/agent-choice.ts` picks one at the bridge's start; only that one is loaded.
`bridge/acp-agent.ts`, with `bridge/commands.ts`, is the adapter's side: the adapter's process, JSON-RPC, the ACP method
names, `_meta` and the adapter's environment. `bridge/sdk-agent.ts` and the other `bridge/sdk-*.ts` files are the SDK's
side, which imports nothing of the adapter's (only `sdk-questions.ts` and `sdk-messages.ts` write `_meta`, the fields
the view reads: a question's choice and the subagent of a call). Of those, `sdk-agent.ts` alone calls the SDK and keeps
the session; the others are pure: the options (`sdk-options`), how each turn ends (`sdk-turns`), the messages and cards
(`sdk-messages`, `sdk-tools`), a stored session as a resume shows it (`sdk-history`), the texts of failures
(`sdk-failures`), what a permission offers and allows (`sdk-permissions`: an allow is built there only, for an offered
option of that request), the forms (`sdk-questions`) and the session's options and commands (`sdk-session`). Both share `claude-cli.ts` (which `claude` runs) and `command-kinds.ts`.
`test/interface.test.mjs` keeps the two apart (it searches the source files of `bridge/`, not the manifests
`package.json` and `package-lock.json`, which name the packages, nor installed packages or hidden files). Everything else of the bridge is on the view's side:
`bridge.ts` (the views' server, the history, the queue, hc status, the timers, pictures and diffs), `relay.ts`,
`terminal.ts`, `assets.ts`, `sessions.ts`.

`shared/acp/contract.ts` (types only) writes down every message between the bridge and the view: 17 kinds to the view
(`ToView`), 9 from it (`FromView`). Both sides use it for what they send and what they handle.
`test/interface.test.mjs` checks that it has the kinds and fields that `test/wire.golden.json` has. A change of the wire
changes both.

The view is `main.ts` (the pane: its session, the connection, the header and the layout) and `link.ts` (its connection
to the bridge), with `views/` (the parts of the pane, each with its own state: `composer.ts`, `question.ts`,
`code-blocks.ts`, `transcript.ts`, `sessions.ts`, `controls.ts`, and `ui.ts` for what they share), `logic/` (pure rules:
the transcript, the tool rows, questions, segments, slash commands) and `data/store.ts` (what the pane keeps).

The tests run the real `bridge.ts` as a process in a temporary copy of `bridge/` (`test/world.mjs`), with the copy's own
`node_modules`: links to four safe packages, and fakes of the adapter's package and the SDK (`test/fake-sdk.mjs`, which says
at its top how a test drives it). What stands in for the agent is a file replaced in the copy, so shipped code has no switch for it:
- `agent-choice.test.mjs`: the setting, `--resume`, and the agent the bridge loads for them.
- `sdk-agent.test.mjs`: the bridge with the setting on, on the fake SDK: what a view gets and what Claude Code is answered.
  `sdk-conversation.test.mjs`: the same for what belongs to which conversation and `claude`, and for the order of things
  that come close together. `sdk-world.mjs` has what the two share.
  The other `sdk-*.test.mjs` call the pure files.
- `replay.test.mjs`: `recordings/session.jsonl`, a real session's messages at the SDK's boundary (edits, a picture, a
  failed tool, a subagent, a command in the background, a compaction, permissions, a question), through the real adapter
  and through the SDK agent; what the view makes of both is compared. The adapter's copy of the bridge takes one event
  after the other, which the SDK agent does itself. `record-session.mjs` makes the recordings anew
  (also `recordings/resumed.json`, the same session as a resume reads it): run it by hand, with a logged-in `claude` (it
  costs a few cents), and read the files before committing them.
- `resume.test.mjs`: `recordings/resumed.json` resumed through the real adapter and through the SDK agent, compared the
  same way; also a second view, and a second bridge. `both.mjs` has what it shares with `replay.test.mjs`.
- `real-adapter.test.mjs`: the installed adapter, copied into the world (`realAdapter`), on the fake SDK.
- `bridge.test.mjs`: `acp-agent.ts` is replaced by `fake-agent.mjs`. The test says what the agent does and checks each
  call the bridge made, with its arguments, and each frame a view got.
- `acp-agent.test.mjs`: `bridge.ts` is replaced by a small driver, which runs the real `acp-agent.ts` against the fake adapter.
  It checks the requests it writes and the events and results it gives.
- `built.test.mjs`: builds the mod in a copy of the checkout and runs some flows of `wire.test.mjs` on the built `.mjs`
  files.
- `wire.test.mjs`: everything real, against the fake adapter. Each flow's frames and lines are compared with
  `wire.golden.json`, the recording of the bridge before the split. Rewrite it only by hand, when the wire is meant to
  change, and read the diff of the file first: `REWRITE_WIRE_GOLDEN_FROM_THIS_BRIDGE=yes node --test mods/acp-view/test/wire.test.mjs`.
  A refactor leaves it as it is; a difference is then a defect of the change. A write of the fake adapter that has several
  lines holds under 4096 bytes, so that it reaches the bridge as one read, and the flows may rely on that. The scenarios that run the bridge on
  a terminal need util-linux `script`.
- `composer.test.mjs`: the composer's keys, without the rest of the view (`keys.mjs` presses a bound key).
- `question.test.mjs`: the question form's keys, without the rest of the view.
- `views.test.mjs`: no file of `views/` imports `main.ts` or names its class, and `main.ts` hands no part the pane.
- `reload.test.mjs`: the real `main.ts` and `link.ts` with a fake host: after a reload, the pane writes what it wrote
  before and finds the same bridge and session.
- One difference from before the split is accepted: when a start or a /clear fails, an update that came in the same read as
  the failed reply may be numbered before the error. The error reaches the bridge one step after the reply, through the
  rejection of `start()` or `clear()`; the two do not depend on each other for the view.
