// One recorded session of Claude Code (recordings/session.jsonl, made by record-session.mjs from a real one) is played
// through the real ACP adapter and through the SDK agent, both on the fake SDK. The view must end up with the same.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { makeWorld } from "./world.mjs";

// The view's own reduction, imported as transcript.test.mjs does.
const url = async (name, swap = (s) => s) => "data:text/javascript," + encodeURIComponent(swap(await readFile(new URL("../" + name, import.meta.url), "utf8")));
const questions = await url("questions.js");
const { Transcript } = await import(await url("transcript.js", (s) => s.replace('"./questions.js"', () => JSON.stringify(questions))));

const recording = (await readFile(new URL("recordings/session.jsonl", import.meta.url), "utf8")).trim().split("\n").map((l) => JSON.parse(l));

// Every difference that stays. Each takes it out of both, and anything else fails the test.
const DIFFERENCES = [
  { why: "the SDK agent's cards carry no _meta but a subagent's parent, which is all the view reads there; the recording has no subagent",
    drop: (seen) => seen.items.forEach((item) => delete item._meta) },
  { why: "mcp, remote-control and plugin are the adapter's own commands, not Claude Code's",
    drop: (seen) => (seen.commands = seen.commands.filter((c) => !["mcp", "remote-control", "plugin"].includes(c.name))) },
  { why: "the adapter names the model and the turn's origin in the usage's _meta, which the view does not read",
    drop: (seen) => delete seen.usage._meta },
];
// Not compared, as the view draws none of it: the session's agent (`claude-agent-sdk`, not the adapter's package), and
// the session's title, which only the adapter reports.

async function play(kind) {
  const sdkAnswers = Object.fromEntries(recording.filter((l) => l.answer).map((l) => [l.answer, { value: l.value }]));
  const w = await makeWorld(kind === "adapter" ? { realAdapter: true, sdkAnswers } : { factory: { acpViewAgent: "sdk" }, sdkAnswers });
  try {
    const view = await w.view();
    const hello = await view.next("hello");
    const { sessionId } = hello.history.find((m) => m.t === "session") ?? await view.seen("session");
    let recorded = null, sent = null;
    const here = (line) => {
      let text = JSON.stringify(line).replaceAll("{{CWD}}", JSON.stringify(w.cwd).slice(1, -1)).replaceAll("00000000-0000-4000-8000-000000000000", sessionId);
      if (recorded) text = text.replaceAll(recorded, sent);
      return JSON.parse(text);
    };
    // What canUseTool gave back, per request.
    const results = [];
    let frames = [];
    const flush = async () => {
      if (frames.length) await w.sdk.frame(...frames);
      frames = [];
    };
    // What the view has of Claude's text, and what the frames so far said.
    const heard = () => view.frames.map((f) => JSON.parse(f)).filter((m) => m.update?.sessionUpdate === "agent_message_chunk").map((m) => m.update.content.text).join("");
    let said = "";
    for (const raw of recording) {
      if (raw.answer) continue;
      if (raw.frame) {
        const { frame } = here(raw);
        // The result ends the turn, so it goes only once the view has all the text before it. bridge.mjs can send the
        // turn's end ahead of a chunk that it reads together with the adapter's answer to the prompt. An agent that held
        // text back until the result would never get there.
        if (frame.type === "result") {
          await flush();
          await view.seen(() => heard() === said, "all of Claude's text before the result");
        }
        if (frame.type === "assistant") said += frame.message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
        frames.push(frame);
        continue;
      }
      await flush();
      const line = here(raw);
      if (line.person === "prompt") view.send({ t: "prompt", text: line.text });
      else if (line.wait === "push") {
        sent = (await w.sdk.pushed()).uuid;
        recorded = raw.uuid;
      } else if (line.canUseTool) {
        const { name, input, options } = line.canUseTool;
        // As live, the card with the whole input is there before Claude Code asks.
        await view.seen((m) => m.t === "update" && m.update.toolCallId === options.toolUseID && Object.keys(m.update.rawInput ?? {}).length > 0, "the card of " + name);
        const call = await w.sdk.canUseTool(name, input, options);
        if (line.person.permit) {
          const asked = await view.next("permission");
          view.send({ t: "permit", id: asked.id, optionId: line.person.permit });
        } else {
          const asked = await view.next("question");
          const [action, content] = line.person.answer;
          view.send({ t: "answer", id: asked.id, action, content });
        }
        results.push(await call.returned);
      } else if (line.hook) {
        await (await w.sdk.hook(line.hook.event, line.hook.input, line.hook.toolUseID)).returned;
      }
    }
    await flush();
    await view.seen((m) => m.t === "turn_end" || m.t === "error", "the end of the turn");
    await view.seen((m) => m.t === "usage" && m.update.cost !== undefined, "the turn's cost");
    // The adapter learns the kinds of the commands later; they may have come before the view connected, too.
    const listed = (m) => m.t === "update" && m.update.sessionUpdate === "available_commands_update" && m.update.availableCommands.every((c) => c.kind);
    await view.seen((m) => (m.t === "hello" ? m.history.some(listed) : listed(m)), "the commands");

    const transcript = new Transcript();
    for (const frame of view.frames) {
      const message = JSON.parse(frame);
      if (message.t === "hello") message.history.forEach((m) => transcript.apply(m));
      else transcript.apply(message);
    }
    const { items, plan, usage, cost, mode, config, commands, suggestion } = transcript;
    // Ids of requests by their order; times, the folder and the session are each run's own.
    const ids = new Map();
    const text = JSON.stringify({ items, plan, usage, cost, mode, config, commands, suggestion, results }, (key, value) => {
      if (key === "ms") return 0;
      if (key === "id" && ["permission", "question"].some((k) => String(value).length && items.some((i) => i.kind === k && i.id === value))) {
        return ids.get(value) ?? ids.set(value, "request " + (ids.size + 1)).get(value);
      }
      return value;
    });
    return JSON.parse(text.replaceAll(w.cwd, "{{CWD}}").replaceAll(sessionId, "{{SESSION}}"));
  } finally {
    await w.stop();
  }
}

test("a recorded session gives the view the same through the adapter and through the SDK agent", async () => {
  const [adapter, sdk] = [await play("adapter"), await play("sdk")];
  for (const { drop } of DIFFERENCES) {
    drop(adapter);
    drop(sdk);
  }
  const differ = Object.keys(adapter).filter((key) => !isDeepStrictEqual(sdk[key], adapter[key]));
  for (const key of differ) assert.deepStrictEqual(sdk[key], adapter[key], key + " (all that differ: " + differ + ")");

  // And the recording holds what it is there for: an edit, a command, a failed tool, a permission and a question.
  const tools = new Map(sdk.items.filter((i) => i.kind === "tool").map((i) => [i.name, i.status]));
  assert.deepEqual(Object.fromEntries(tools), { Write: "completed", Edit: "completed", Bash: "completed", Read: "failed", AskUserQuestion: "completed" });
  assert.equal(sdk.items.filter((i) => i.kind === "permission").length, 2);
  assert.equal(sdk.items.filter((i) => i.kind === "question").length, 1);
  assert.deepEqual(sdk.results.map((r) => r.behavior), ["allow", "allow", "allow"]);
});
