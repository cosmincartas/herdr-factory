// The helper, run on an invented session in a throwaway HOME with a fake hc and git, against a recorded summary.
// node --test mods/agent-observatory/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HELPER = fileURLToPath(new URL("../helper/snapshot.ts", import.meta.url));
const GOLDEN = fileURLToPath(new URL("snapshot.golden.json", import.meta.url));

const T0 = Date.parse("2026-03-02T10:00:00Z");
const iso = (s) => new Date(T0 + s * 1000).toISOString();

function put(file, text, mtime) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mtime != null) utimesSync(file, (T0 + mtime * 1000) / 1000, (T0 + mtime * 1000) / 1000);
}
const jsonl = (records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";

function program(file, body) {
  put(file, "#!" + process.execPath + "\n" + body);
  chmodSync(file, 0o755);
}

// ---------- Claude ----------
function claude(cwd) {
  const base = { sessionId: "claude-root", cwd, gitBranch: "feat/demo" };
  const say = (s, text) => ({ ...base, type: "user", timestamp: iso(s), origin: { kind: "human" }, message: { content: text } });
  const call = (s, id, name, input, more = {}) => ({ ...base, ...more, type: "assistant", timestamp: iso(s),
    message: { id: "msg-" + id, model: "invented-model", usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }, content: [{ type: "tool_use", id, name, input }] } });
  const done = (s, id, error = false) => ({ ...base, type: "user", timestamp: iso(s), message: { content: [{ type: "tool_result", tool_use_id: id, is_error: error }] } });
  const out = [
    say(0, "<command-name>/sdd</command-name> <command-args>build the   lantern index</command-args>"),
    call(2, "skill", "Skill", { skill: "intent" }), done(3, "skill"),
    call(4, "write", "Write", { file_path: "docs/context-engineering/demo/spec.md", content: "see docs/context-engineering/other/plan.md" }), done(6, "write"),
    call(8, "ask", "AskUserQuestion", { questions: [] }), done(28, "ask"),
    call(30, "patch", "apply_patch", "*** Add File: docs/context-engineering/demo/tasks.md\n+one"), done(31, "patch"),
    call(32, "repl", "REPL", { code: "1" }),
    call(33, "inner", "Bash", { command: "cd /srv && hc run scout look\nhc wait term-x" }, { isVirtual: true }), done(34, "inner"),
    done(35, "repl"),
  ];
  for (let i = 0; i < 20; i++) out.push(call(40 + 2 * i, "loop" + i, "Bash", { command: "git status --short" }), done(41 + 2 * i, "loop" + i, i < 5));
  out.push(
    { ...base, type: "system", subtype: "turn_duration", timestamp: iso(90), durationMs: 90000 },
    say(300, "now check it"),
    call(310, "long", "Bash", { command: "npm run build" }), done(310 + 31 * 60, "long"),
    call(2200, "open", "Read", { file_path: "notes.md" }),
    { ...base, type: "system", subtype: "turn_duration", timestamp: iso(2205), durationMs: 1905000 },
    { type: "cost-state", totalCostUSD: 1.25, totalAPIDuration: 60000, totalToolDuration: 30000 },
  );
  return out;
}

// ---------- Codex ----------
function codex(cwd) {
  const at = (s, type, payload) => ({ timestamp: iso(s), type, payload });
  return [
    at(100, "session_meta", { id: "codex-child", cwd, timestamp: iso(100), git: { branch: "feat/demo" }, cli_version: "0.0.1" }),
    at(101, "turn_context", { model: "invented-codex" }),
    at(102, "event_msg", { type: "task_started", turn_id: "a" }),
    at(102, "event_msg", { type: "user_message", message: "count the lanterns" }),
    at(103, "response_item", { type: "function_call", call_id: "c1", name: "shell", arguments: JSON.stringify({ cmd: "cargo test --quiet" }) }),
    at(110, "response_item", { type: "function_call_output", call_id: "c1", output: "exit_code: 1" }),
    at(111, "response_item", { type: "custom_tool_call", call_id: "c2", name: "exec", input: "await tools.exec_command({cmd: \"ls -a\"})" }),
    at(112, "response_item", { type: "custom_tool_call_output", call_id: "c2", output: { exit_code: 0 } }),
    at(113, "event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 2000, output_tokens: 300, cached_input_tokens: 1500 } } }),
    at(120, "event_msg", { type: "task_complete", turn_id: "a", duration_ms: 18000 }),
  ];
}

// ---------- Pi ----------
function pi(cwd) {
  const message = (s, m) => ({ type: "message", timestamp: iso(s), message: m });
  return [
    { type: "session", id: "pi-child", cwd, timestamp: iso(200) },
    { type: "model_change", modelId: "invented-pi", timestamp: iso(200) },
    message(201, { role: "user", content: [{ type: "text", text: "sweep the pier" }] }),
    message(203, { role: "assistant", model: "invented-pi", usage: { input: 50, output: 20, cacheRead: 5, cost: { total: 0.02 } }, content: [{ type: "toolCall", id: "p1", name: "bash", arguments: { command: "pnpm lint" } }] }),
    message(209, { role: "toolResult", toolCallId: "p1", isError: false, durationMs: 4000 }),
  ];
}

// The helper names a worktree by the first .herdr/worktrees/<repo>/<name> in a folder's path. With the temp folder inside
// a real one (TMPDIR), the invented session spells that part so that it isn't taken for its own: the folder is the same.
const spelled = (path) => path.replaceAll("/.herdr/worktrees/", "/.herdr/./worktrees/");

function world(home) {
  // Put together as text: join would take the "." out again.
  const said = spelled(home);
  const repo = said + "/.herdr/worktrees/demo-repo/feat-demo", other = said + "/plain";
  const projects = join(home, ".claude/projects/demo");
  const root = join(projects, "claude-root.jsonl");
  put(root, jsonl(claude(repo)), 3000);
  put(join(projects, "broken.jsonl"), "null\n", 2900);
  put(join(projects, "empty.jsonl"), jsonl([{ type: "summary" }]), 2800);
  // The oldest file: --max leaves it out.
  put(join(projects, "old.jsonl"), jsonl([{ sessionId: "old", type: "user", timestamp: iso(-500), origin: { kind: "human" }, message: { content: "left out" } }]), -400);
  put(join(home, ".codex/sessions/2026/03/02/rollout-codex-child.jsonl"), jsonl(codex(repo)), 2700);
  put(join(home, ".pi/agent/sessions/plain/pi-child.jsonl"), jsonl(pi(other)), 2600);
  put(join(home, ".local/state/herdr-acp-view/terminals/term-root.json"), JSON.stringify({ session_id: "claude-root", transcript_path: root }));

  const docs = join(repo, "docs/context-engineering/demo");
  for (const [stage, mtime] of [["intent", 1], ["spec", 6], ["tasks", 31]]) put(join(docs, stage + ".md"), "# " + stage + "\n", mtime);

  const ms = (s) => T0 + s * 1000;
  const terminals = {
    "term-root": { agent: "claude", state: "running", where: "demo", info: { created_ms: ms(-90), argv: ["claude"], cwd: repo } },
    "term-codex": { agent: null, state: "exited", where: "demo", info: { parent: "term-root", created_ms: ms(30), finished_ms: ms(130), argv: ["sh", "hc-agent.sh", "codex"], cwd: repo } },
    "term-pi": { agent: "pi", state: "running", where: "demo", info: { parent: "term-root", created_ms: ms(198), argv: ["/bin/zsh"], foreground: { cwd: other, argv: ["pi"] } } },
    "term-lost": { agent: "codex", state: "exited", where: "demo", info: { parent: "term-codex", created_ms: ms(125), argv: ["codex"], cwd: said + "/nowhere" } },
    "term-shell": { agent: null, state: "running", where: "demo", info: { parent: "term-root", created_ms: ms(20), argv: ["/bin/bash"], cwd: repo } },
    "term-alone": { agent: null, state: "running", where: "elsewhere", info: { created_ms: ms(0), argv: ["/bin/bash"], cwd: home } },
  };
  const bin = join(home, "bin");
  program(join(bin, "hc"), `const terminals = ${JSON.stringify(terminals)};
const [verb, address] = process.argv.slice(2);
if (verb === "ls") process.stdout.write(JSON.stringify({ terminals: Object.entries(terminals).map(([a, t]) => ({ address: a, agent: t.agent, state: t.state, where: t.where })) }));
else if (verb === "get" && terminals[address]) process.stdout.write(JSON.stringify(terminals[address].info));
else process.exit(1);
`);
  program(join(bin, "git"), `const [, dir, verb] = process.argv.slice(2);
if (dir !== ${JSON.stringify(repo)}) process.exit(128);
process.stdout.write(verb === "rev-parse" ? dir + "\\n" : "feat/demo\\n");
`);
  return bin;
}

test("the summary of an invented session is the recorded one", (t) => {
  const home = mkdtempSync(join(tmpdir(), "observatory-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = world(home);
  const out = join(home, "out/summary.json");
  // --days reaches back to the fixed dates above, whenever this runs.
  const run = spawnSync(process.execPath, [HELPER, "--days", "36500", "--max", "5", "--out", out], { env: { HOME: home, PATH: bin, TZ: "UTC" }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const summary = JSON.parse(readFileSync(out, "utf8").replaceAll(spelled(home), "<home>").replaceAll(home, "<home>"));
  assert.equal(typeof summary.generated, "number");
  summary.generated = 0;
  if (process.env.RECORD_SNAPSHOT_GOLDEN) writeFileSync(GOLDEN, JSON.stringify(summary, null, 1) + "\n");
  assert.deepEqual(summary, JSON.parse(readFileSync(GOLDEN, "utf8")));
});
