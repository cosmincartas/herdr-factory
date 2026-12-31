// Makes recordings/session.jsonl, what replay.test.mjs plays: one real session of Claude Code through the SDK, as it
// happened at the SDK's boundary. Run by hand, with a logged-in claude; never by ./test.sh. It costs a few cents.
//
//   node test/record-session.mjs                         writes test/recordings/session.jsonl
//
// The session runs in a new temporary folder without the person's settings, hooks, skills, MCP servers or session file,
// and lets only the steps below run. What it keeps is chosen field by field, the folder becomes {{CWD}},
// and it writes nothing when the text still holds the home folder, the user's or the host's name, or an e-mail address.
// Read the file before committing it.

import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { installedClaude } from "../bridge/claude-cli.mjs";
import { queryOptions } from "../bridge/sdk-options.mjs";
import { permissionRequest, writePreview } from "../bridge/sdk-permissions.mjs";
import { questionForm, questionResult } from "../bridge/sdk-questions.mjs";
import { toolCard } from "../bridge/sdk-tools.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "recordings/session.jsonl");
const require = createRequire(join(HERE, "../bridge/bridge.mjs"));
const { query } = await import(pathToFileURL(require.resolve("@anthropic-ai/claude-agent-sdk")).href);

const PROMPT = "Do these five steps in order, one tool call at a time, and go on when one fails. "
  + "1: create notes.txt with the Write tool, holding the two lines alpha and beta. "
  + "2: change beta to gamma in it with the Edit tool. "
  + "3: run `wc -l notes.txt` with the Bash tool. "
  + "4: read missing.txt with the Read tool (it does not exist, that is expected). "
  + "5: ask me with the AskUserQuestion tool whether I prefer red or blue. Then answer with one short sentence.";
const SESSION = "00000000-0000-4000-8000-000000000000";
const BUILTIN_TOOLS = ["Bash", "Read", "Edit", "Write", "AskUserQuestion", "Grep", "Glob"];
const COMMANDS = ["compact", "context", "clear"];

const cwd = await realpath(await mkdtemp(join(process.env.RECORD_IN ?? tmpdir(), "acp-view-record-")));
const lines = [];
const record = (line) => lines.push(structuredClone(line));

// The person's login, and nothing of a session this may be run from.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|HC_|HERDR)/.test(k)));
Object.assign(env, { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false" });

// Nothing else gets to run than what the steps ask for, in that folder.
const expected = (name, input) => (name === "AskUserQuestion" ? true : name === "Bash" ? input.command === "wc -l notes.txt"
  : ["Write", "Edit", "Read"].includes(name) && [join(cwd, "notes.txt"), join(cwd, "missing.txt")].includes(input.file_path));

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

async function hook(input, toolUseID) {
  const { hook_event_name: event, session_id, transcript_path, cwd: _, effort, prompt_id, ...rest } = input;
  if (event !== "PostModelSwitch") record({ hook: { event, input: rest, toolUseID } });
  return { continue: true };
}

let push;
const prompted = new Promise((resolve) => (push = resolve));
let finish;
const finished = new Promise((resolve) => (finish = resolve));
async function* messages() {
  yield await prompted;
  await finished;
}

const options = queryOptions({
  cwd, sessionId: randomUUID(), mode: "default", allowBypass: false, claude: installedClaude(), env,
  canUseTool, onElicitation: async () => ({ action: "cancel" }), onUserDialog: async () => ({ behavior: "cancelled" }),
  hook, abortController: new AbortController(), stderr: (d) => process.stderr.write(d),
});
const q = query({ prompt: messages(), options: { ...options, model: "haiku", settingSources: [], strictMcpConfig: true, persistSession: false } });

const answers = {};
let cost = null;
answers.initializationResult = await q.initializationResult();
answers.getSettings = await q.getSettings();
const uuid = randomUUID();
record({ person: "prompt", text: PROMPT });
record({ wait: "push", uuid });
push({ type: "user", message: { role: "user", content: [{ type: "text", text: PROMPT }] }, parent_tool_use_id: null, uuid, origin: { kind: "human" } });

let timer = setTimeout(() => { console.error("no end in 3 minutes"); process.exit(1); }, 180_000);
try {
  for await (const msg of q) {
    record({ frame: msg });
    if (msg.type === "result") {
      cost = msg.total_cost_usd;
      // The suggestion follows the result, when there is one.
      clearTimeout(timer);
      timer = setTimeout(() => { finish(); q.close(); }, 8_000);
    }
    if (msg.type === "prompt_suggestion") break;
  }
} catch (e) {
  if (cost === null) throw e;
}
clearTimeout(timer);
finish();
q.close();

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
  return ["status", "session_state_changed", "thinking_tokens"].includes(msg.subtype) ? out : null;
}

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
// bound) become a fixed word.
let text = scrubbed.map((line) => JSON.stringify(line, (key, v) => (key === "signature" && v ? "sig" : v))).join("\n") + "\n";
text = text.replaceAll(cwd, "{{CWD}}").replaceAll(cwd.replaceAll("/", "-"), "{{CWD}}").replaceAll(options.sessionId, SESSION);
const ids = new Map();
text = text.replace(/\b(msg|toolu)_[A-Za-z0-9]{10,}/g, (id, kind) => ids.get(id) ?? ids.set(id, `${kind}_recorded${ids.size + 1}`).get(id));

const forbidden = [homedir(), userInfo().username, hostname()].filter((s) => s && s.length > 2);
const found = forbidden.filter((s) => text.toLowerCase().includes(s.toLowerCase()));
const mail = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g);
if (found.length || mail) {
  console.error("not written, the text still holds:", [...found, ...(mail ?? [])], "; see", join(cwd, "refused.jsonl"));
  await writeFile(join(cwd, "refused.jsonl"), text);
  process.exit(1);
}
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, text);
console.log("wrote", OUT, lines.length, "lines; cost in USD:", cost, "; folder:", cwd);
if (!process.env.RECORD_IN) await rm(cwd, { recursive: true, force: true });
process.exit(0);
