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

// The items and, inside a subagent's card, its steps.
const cards = (items) => items.flatMap((i) => [i, ...cards(i.children ?? [])]);

// Every difference that stays. Each takes it out of both, and anything else fails the test.
const DIFFERENCES = [
  { why: "the SDK agent's cards carry no _meta but a subagent's parent, which is all the view reads there",
    drop: (seen) => cards(seen.items).forEach((item) => {
      const parentToolUseId = item._meta?.claudeCode?.parentToolUseId;
      delete item._meta;
      if (parentToolUseId) item._meta = { claudeCode: { parentToolUseId } };
    }) },
  { why: "the SDK agent's id of a compaction card starts with compact-; the view draws no id",
    drop: (seen) => seen.items.filter((i) => i.title === "Compact conversation").forEach((i) => (i.toolCallId = i.toolCallId.replace(/^compact-/, ""))) },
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
    // The ids of the recorded prompts, and those the agent gave the ones sent now.
    const uuids = new Map();
    let prompts = 0, answered = 0;
    const here = (line) => {
      let text = JSON.stringify(line).replaceAll("{{CWD}}", JSON.stringify(w.cwd).slice(1, -1)).replaceAll("00000000-0000-4000-8000-000000000000", sessionId);
      for (const [recorded, sent] of uuids) text = text.replaceAll(recorded, sent);
      return JSON.parse(text);
    };
    // What canUseTool gave back, per request.
    const results = [];
    let frames = [];
    const flush = async () => {
      if (frames.length) await w.sdk.frame(...frames);
      frames = [];
    };
    const got = () => view.frames.map((f) => JSON.parse(f)).flatMap((m) => (m.t === "hello" ? m.history : [m]));
    // What the view has of Claude's text, and what the frames so far said.
    const heard = () => got().filter((m) => m.update?.sessionUpdate === "agent_message_chunk").map((m) => m.update.content.text).join("");
    let said = "";
    // Every result so far has reached the view, as the cost that comes with it.
    const settled = async () => {
      await flush();
      await view.seen(() => got().filter((m) => m.t === "usage" && m.update.cost !== undefined).length >= answered, "the cost of result " + answered);
      await view.seen(() => got().filter((m) => m.t === "turn_end").length >= prompts, "the end of turn " + prompts);
      // A turn Claude started itself has no turn_end: the count of what runs says when it is over.
      await view.seen(() => (got().findLast((m) => m.t === "working")?.working ?? 0) === 0, "nothing running");
    };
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
          // The result of /compact is empty, and the adapter reports no cost for it.
          if (frame.result) answered++;
        }
        if (frame.type === "assistant") said += frame.message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
        frames.push(frame);
        // As live, what Claude does next comes after the bridge is done with this: a turn of its own after a background
        // command would else be read before the end of the turn before it.
        if (frame.subtype === "session_state_changed" && frame.state === "idle") await settled();
        continue;
      }
      await flush();
      const line = here(raw);
      if (line.person === "prompt") {
        // As live, the person's next prompt comes once Claude is done.
        if (prompts) await settled();
        prompts++;
        view.send({ t: "prompt", text: line.text });
      } else if (line.wait === "push") {
        uuids.set(raw.uuid, (await w.sdk.pushed(prompts)).uuid);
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
        await view.seen((m) => m.t === "update" && m.update.toolCallId === line.hook.toolUseID, "the card of " + line.hook.input.tool_name);
        await (await w.sdk.hook(line.hook.event, line.hook.input, line.hook.toolUseID)).returned;
      }
    }
    await settled();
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
    return { seen: JSON.parse(text.replaceAll(w.cwd, "{{CWD}}").replaceAll(sessionId, "{{SESSION}}")), wire: got() };
  } finally {
    await w.stop();
  }
}

test("a recorded session gives the view the same through the adapter and through the SDK agent", async () => {
  const [{ seen: adapter }, { seen: sdk, wire }] = [await play("adapter"), await play("sdk")];
  for (const { drop } of DIFFERENCES) {
    drop(adapter);
    drop(sdk);
  }
  const differ = Object.keys(adapter).filter((key) => !isDeepStrictEqual(sdk[key], adapter[key]));
  for (const key of differ) assert.deepStrictEqual(sdk[key], adapter[key], key + " (all that differ: " + differ + ")");

  // And the recording holds what it is there for: edits, a picture, a failed tool, a subagent's nested steps, a command in
  // the background, a compaction, permissions and a question.
  const named = (items) => items.filter((i) => i.kind === "tool").map((i) => [i.name ?? i.title, i.status, ...(i.children ? [named(i.children)] : [])]);
  const done = (name) => [name, "completed"];
  assert.deepEqual(named(sdk.items), [done("Write"), done("Edit"), done("Bash"), done("Read"), ["Read", "failed"], done("AskUserQuestion"),
    ["Agent", "completed", [done("Bash"), done("Read")]], done("Bash"), done("Compact conversation")]);
  assert.equal(sdk.items.find((i) => i.title === "Read picture.png").content[0].content.type, "image");
  assert.equal(sdk.items.find((i) => i.name === "Agent").content[0].content.text, 'notes.txt is 12 bytes, and its contents are two lines: "alpha" and "gamma".');
  assert.equal(sdk.items.filter((i) => i.kind === "permission").length, 2);
  assert.equal(sdk.items.filter((i) => i.kind === "question").length, 1);
  assert.deepEqual(sdk.results.map((r) => r.behavior), ["allow", "allow", "allow"]);
  // The person's messages are theirs alone: none of what Claude Code writes under their name around a compaction.
  assert.deepEqual(sdk.items.filter((i) => i.kind === "user").map((i) => i.text),
    recording.filter((l) => l.person === "prompt").map((l) => l.text));

  // The background command's end starts a turn of Claude's own: no prompt and no end of a turn, and the view counts it
  // as working from before its first word until after its last.
  const followUp = recording.slice(recording.findIndex((l) => l.frame?.origin?.kind === "human" && l.frame.type === "result") + 1)
    .find((l) => l.frame?.type === "assistant").frame.message.id;
  const report = wire.flatMap((m, i) => (m.update?.sessionUpdate === "agent_message_chunk" && m.update.content.text && m.update.messageId === followUp ? [i] : []));
  assert.ok(report.length, "the follow-up's answer");
  const count = (to) => wire.slice(0, to).findLast((m) => m.t === "working")?.working;
  const began = wire.slice(0, report[0]).findLastIndex((m) => m.t === "turn_end");
  assert.equal(count(wire.slice(0, report[0]).findIndex((m, i) => i > began && m.t === "working" && m.working > 0)), 0, "ready after the turn before");
  assert.ok(count(report[0]) > 0, "working at its first word");
  assert.ok(wire.slice(report[0], report.at(-1)).every((m) => m.t !== "turn_end" && !(m.t === "working" && m.working === 0)), "working all along");
  assert.equal(count(wire.findIndex((m, i) => i > report.at(-1) && m.t === "user")), 0, "ready after it");
});
