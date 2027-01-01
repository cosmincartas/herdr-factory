// Makes recordings/session.jsonl, what replay.test.mjs plays: one real session of Claude Code through the SDK, as it
// happened at the SDK's boundary. And recordings/resumed.json: the same session as a resume reads it from disk: the
// SDK's chain after the compaction, the transcript's records, the adapter's history across the compaction and each
// subagent's messages. Run by hand, with a logged-in claude; never by ./test.sh. It costs a few cents.
//
//   node test/record-session.mjs [folder]                writes the two files to test/recordings/ or to the folder
//
// The session runs in a new temporary folder without the person's settings, hooks, skills or MCP servers, and lets only
// the steps below run. Its transcript stays in Claude's folder, under the id printed at the end. What is kept is chosen
// field by field, the folder becomes {{CWD}}, and it writes nothing when the text still holds the home folder, the user's
// or the host's name, or an e-mail address. Read the files before committing them.

import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { installedClaude } from "../bridge/claude-cli.mjs";
import { queryOptions } from "../bridge/sdk-options.mjs";
import { permissionRequest, writePreview } from "../bridge/sdk-permissions.mjs";
import { questionForm, questionResult } from "../bridge/sdk-questions.mjs";
import { toolCard } from "../bridge/sdk-tools.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(process.argv[2] ?? join(HERE, "recordings"));
const require = createRequire(join(HERE, "../bridge/bridge.mjs"));
const { query, getSessionMessages, getSubagentMessages, listSubagents, importSessionToStore } = await import(pathToFileURL(require.resolve("@anthropic-ai/claude-agent-sdk")).href);
// The adapter's own reading of a compacted session, so that the fixture is not ours.
const { readHistoryAcrossCompactions } = await import(pathToFileURL(join(HERE, "../bridge/node_modules/@agentclientprotocol/claude-agent-acp/dist/resumed-session.js")).href);

const BACKGROUND = "sleep 15 && echo finished";
const PROMPT = "Do these eight steps in order, one tool call at a time, and go on when one fails. "
  + "1: create notes.txt with the Write tool, holding the two lines alpha and beta. "
  + "2: change beta to gamma in it with the Edit tool. "
  + "3: run `wc -l notes.txt` with the Bash tool. "
  + "4: read picture.png with the Read tool. "
  + "5: read missing.txt with the Read tool (it does not exist, that is expected). "
  + "6: ask me with the AskUserQuestion tool whether I prefer red or blue. "
  + "7: start one general-purpose agent with the Agent tool, with run_in_background set to false, and this task: "
  + "\"Run `wc -c notes.txt` with the Bash tool, then read notes.txt with the Read tool, then report both in one sentence.\" "
  + `8: run \`${BACKGROUND}\` with the Bash tool, with run_in_background set to true. `
  + "Then answer with one short sentence at once: do not wait for that command and do not check on it. "
  + "When you are told later that it ended, answer with one short sentence without using a tool.";
// Sent one by one, once the background command's own turn is over.
const LATER = ["/compact", "Which two lines does notes.txt hold now? Answer in one short sentence, without using a tool."];
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC";
const SESSION = "00000000-0000-4000-8000-000000000000";
const BUILTIN_TOOLS = ["Agent", "Task", "Bash", "Read", "Edit", "Write", "AskUserQuestion", "Grep", "Glob"];
const COMMANDS = ["compact", "context", "clear"];
const SYSTEM = ["status", "session_state_changed", "thinking_tokens", "compact_boundary", "task_started", "task_progress", "task_updated",
  "task_notification", "background_tasks_changed"];

const cwd = await realpath(await mkdtemp(join(process.env.RECORD_IN ?? tmpdir(), "acp-view-record-")));
await writeFile(join(cwd, "picture.png"), Buffer.from(PNG, "base64"));
const lines = [];
const record = (line) => lines.push(structuredClone(line));

// The person's login, and nothing of a session this may be run from.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|HC_|HERDR)/.test(k)));
Object.assign(env, { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_SUBAGENT_MODEL: "haiku" });

// Nothing else gets to run than what the steps ask for, in that folder.
const FILES = ["notes.txt", "picture.png", "missing.txt"].map((f) => join(cwd, f));
const expected = (name, input) => (name === "AskUserQuestion" ? true
  : name === "Agent" ? input.run_in_background !== true
    : name === "Bash" ? ["wc -l notes.txt", "wc -c notes.txt", BACKGROUND].includes(input.command)
      : ["Write", "Edit", "Read"].includes(name) && FILES.includes(input.file_path));

async function canUseTool(name, input, asked) {
  const { signal, requestId, ...options } = asked;
  if (!expected(name, input)) return { behavior: "deny", message: "Not one of the steps." };
  let person, result;
  if (name === "AskUserQuestion") {
    const form = questionForm(input);
    const content = { question_0: form.schema.properties.question_0.oneOf[0].const };
    person = { answer: ["accept", content] };
    result = questionResult(input, "accept", content);
  } else {
    const preview = name === "Write" ? await writePreview(input, cwd, readFile) : undefined;
    const card = toolCard(name, input, { cwd });
    const request = permissionRequest(name, input, asked, { cwd, card: { ...card, ...(preview ? { content: preview } : {}) } });
    // "Always" only for the edit, whose rule lasts for this session alone.
    const always = name === "Edit" && asked.suggestions?.every((s) => s.destination === "session") && request.options.find((o) => o.optionId === "allow-with-updates");
    const option = always ? always.optionId : "allow-once";
    person = { permit: option };
    result = request.decide(option);
  }
  record({ canUseTool: { name, input, options }, person });
  return result;
}

// Where Claude keeps this session: the installed claude may pick another folder than the default.
let transcript;
async function hook(input, toolUseID) {
  transcript ??= input.transcript_path;
  const { hook_event_name: event, session_id, transcript_path, cwd: _, effort, prompt_id, ...rest } = input;
  if (event !== "PostModelSwitch") record({ hook: { event, input: rest, toolUseID } });
  return { continue: true };
}

const inbox = [];
let wake = () => {};
let closed = false;
const finish = () => { closed = true; wake(); };
async function* messages() {
  while (true) {
    while (!inbox.length && !closed) await new Promise((r) => (wake = r));
    if (!inbox.length) return;
    yield inbox.shift();
  }
}
function say(text) {
  const uuid = randomUUID();
  record({ person: "prompt", text });
  record({ wait: "push", uuid });
  inbox.push({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, parent_tool_use_id: null, uuid, origin: { kind: "human" } });
  wake();
}

const options = queryOptions({
  cwd, sessionId: randomUUID(), mode: "default", allowBypass: false, claude: installedClaude(), env,
  canUseTool, onElicitation: async () => ({ action: "cancel" }), onUserDialog: async () => ({ behavior: "cancelled" }),
  hook, abortController: new AbortController(), stderr: (d) => process.stderr.write(d),
});
const q = query({ prompt: messages(), options: { ...options, model: "haiku", settingSources: [], strictMcpConfig: true, maxBudgetUsd: 0.4 } });

const answers = {};
let cost = null;
answers.initializationResult = await q.initializationResult();
answers.getSettings = await q.getSettings();
say(PROMPT);

// A turn is over when Claude is idle after a result. The first idle is before the background command ends, so the next
// prompt waits for the turn that its end starts.
const later = [...LATER];
let result = false, followed = false, done = false;
let timer = setTimeout(() => { console.error("no end in 5 minutes"); process.exit(1); }, 300_000);
try {
  for await (const msg of q) {
    record({ frame: msg });
    if (msg.type === "result") {
      cost = msg.total_cost_usd;
      result = true;
      followed ||= msg.origin?.kind === "task-notification";
    }
    if (msg.type !== "system" || msg.subtype !== "session_state_changed" || msg.state !== "idle" || !result || !followed) continue;
    result = false;
    if (later.length) say(later.shift());
    else if (!done) {
      done = true;
      // The suggestion follows, when there is one. Ending the input lets claude write its transcript and exit.
      clearTimeout(timer);
      timer = setTimeout(finish, 8_000);
    }
  }
} catch (e) {
  if (!done) throw e;
}
clearTimeout(timer);
finish();
q.close();
if (!done) { console.error("the session ended early; see", cwd); await writeFile(join(cwd, "raw.json"), JSON.stringify(lines)); process.exit(1); }

// --- the session as a resume reads it ------------------------------------------------------------------------------

process.env.CLAUDE_CONFIG_DIR = dirname(dirname(dirname(transcript)));
const id = options.sessionId;
const chain = await getSessionMessages(id);
const records = [];
await importSessionToStore(id, { append: async (_key, batch) => { records.push(...batch); }, load: async () => null }, { includeSubagents: false });
const full = await readHistoryAcrossCompactions(id, chain, console);
const subagents = {};
for (const agent of await listSubagents(id)) subagents[agent] = await getSubagentMessages(id, agent);

// --- what is kept --------------------------------------------------------------------------------------------------

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const init = answers.initializationResult;
const applied = pick(answers.getSettings.applied, ["model", "effort", "ultracode", "ultracodeRequested", "ultracodeAvailable"]);
// Only the aliases: the longer list depends on the account.
const models = init.models.filter((m) => !m.overflow);
const commands = init.commands.filter((c) => COMMANDS.includes(c.name));
const kept = {
  initializationResult: {
    ...pick(init, ["current_permission_mode", "fast_mode_state", "claude_code_version"]),
    models, commands, agents: [], output_style: "default", available_output_styles: ["default"], account: {},
  },
  getSettings: { effective: {}, sources: [], applied },
  supportedCommands: commands,
  supportedAgents: [],
};

// A frame as it is kept, or null. Everything that describes the person's set-up is left out.
function frame(msg) {
  if (msg.type === "rate_limit_event" || msg.type === "auth_status") return null;
  const out = { ...msg };
  delete out.request_id;
  delete out.timestamp;
  delete out.written_at;
  delete out.request_sent_wall_ms;
  delete out.credential_expires_at;
  if (msg.type !== "system") return out;
  if (msg.subtype === "init") {
    return {
      ...pick(msg, ["type", "subtype", "cwd", "session_id", "model", "permissionMode", "capabilities", "claude_code_version", "fast_mode_state", "output_style", "uuid"]),
      tools: (msg.tools ?? []).filter((t) => BUILTIN_TOOLS.includes(t)),
      mcp_servers: [], slash_commands: commands.map((c) => c.name), agents: [], skills: [], plugins: [],
    };
  }
  return SYSTEM.includes(msg.subtype) ? out : null;
}

// A record of the transcript as it is kept: what links it to the others, and what a reader of the history draws. The
// rest of it describes the set-up (attachments, folders, branch, version).
const LINKS = ["type", "uuid", "parentUuid", "logicalParentUuid", "isSidechain", "sessionId", "timestamp"];
function keptRecord(r) {
  if (r.type === "user" || r.type === "assistant") return pick(r, [...LINKS, "message", "isMeta", "isCompactSummary", "isVisibleInTranscriptOnly", "permissionMode", "origin"]);
  if (r.type === "system") return pick(r, [...LINKS, "subtype", ...(["compact_boundary", "local_command"].includes(r.subtype) ? ["content", "compactMetadata"] : [])]);
  if (r.type === "attachment") return { ...pick(r, LINKS), attachment: { type: r.attachment?.type } };
  return r.uuid ? pick(r, LINKS) : null;
}
const resumed = { chain, records: records.flatMap((r) => keptRecord(r) ?? []), full, subagents };

const scrubbed = [
  ...Object.entries(kept).map(([answer, value]) => ({ answer, value })),
  ...lines.flatMap((line) => {
    if (!line.frame) return [line];
    const next = frame(line.frame);
    return next ? [{ frame: next }] : [];
  }),
];

// A path that streams in pieces can't be found: the pieces of one tool's input, or of one thought, become one piece.
const FIELDS = { input_json_delta: "partial_json", thinking_delta: "thinking" };
for (let i = scrubbed.length - 1; i > 0; i--) {
  const at = scrubbed[i].frame?.event, before = scrubbed[i - 1].frame?.event;
  const field = FIELDS[at?.delta?.type];
  if (!field || before?.delta?.type !== at.delta.type || before.index !== at.index) continue;
  before.delta[field] += at.delta[field];
  scrubbed.splice(i, 1);
}

// Ids of the real session and of the API become made-up ones, and thinking signatures (opaque, possibly account
// bound) become a fixed word. Claude names its own folders of a session after cwd, with every other character as "-",
// and a compaction's summary names the transcript's whole path.
const ids = new Map();
// A compaction's record also names the account's organization.
const json = (value) => JSON.stringify(value, (key, v) => (/organization/i.test(key) ? undefined : key === "signature" && v ? "sig" : v));
const scrub = (text) => text.replaceAll(process.env.CLAUDE_CONFIG_DIR, "{{CONFIG}}").replaceAll(cwd, "{{CWD}}").replaceAll(cwd.replace(/[^A-Za-z0-9]/g, "-"), "{{CWD}}")
  .replace(/\/tmp\/claude-\d+/g, "{{TMP}}").replaceAll(options.sessionId, SESSION)
  .replace(/\b(msg|toolu)_[A-Za-z0-9]{10,}/g, (id, kind) => ids.get(id) ?? ids.set(id, `${kind}_recorded${ids.size + 1}`).get(id));
const files = {
  "session.jsonl": scrub(scrubbed.map(json).join("\n") + "\n"),
  "resumed.json": scrub(json(resumed) + "\n"),
};

const forbidden = [homedir(), userInfo().username, hostname()].filter((s) => s && s.length > 2);
const text = Object.values(files).join("");
const found = forbidden.filter((s) => text.toLowerCase().includes(s.toLowerCase()));
const mail = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g);
if (found.length || mail) {
  console.error("not written, the text still holds:", [...found, ...(mail ?? [])], "; see", join(cwd, "refused.txt"));
  await writeFile(join(cwd, "refused.txt"), text);
  process.exit(1);
}
await mkdir(OUT, { recursive: true });
for (const [name, content] of Object.entries(files)) await writeFile(join(OUT, name), content);
console.log("wrote", Object.keys(files).join(" and "), "to", OUT, ";", lines.length, "lines; cost in USD:", cost, "; folder:", cwd);
console.log("Claude's transcript:", transcript);
if (!process.env.RECORD_IN) await rm(cwd, { recursive: true, force: true });
process.exit(0);
