// What the tests that compare the two agents share (replay.test.mjs, resume.test.mjs): the recorded session's answers,
// what a view ends up with, and the differences that both tests have.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";

// The view's own reduction, imported as transcript.test.mjs does.
const url = async (name, swap = (s) => s) => "data:text/javascript," + encodeURIComponent(swap(await readFile(new URL("../" + name, import.meta.url), "utf8")));
const questions = await url("questions.js");
const { Transcript } = await import(await url("transcript.js", (s) => s.replace('"./questions.js"', () => JSON.stringify(questions))));

export const recording = (await readFile(new URL("recordings/session.jsonl", import.meta.url), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
/** What the recorded Claude Code answered, for makeWorld's sdkAnswers. */
export const recordedAnswers = Object.fromEntries(recording.filter((l) => l.answer).map((l) => [l.answer, { value: l.value }]));

// The bridge handles the agent's events side by side, and one with a diff or a picture takes it longer than the next one.
// So what the adapter sends close together can reach the view out of order (a card left pending, text before the call it
// follows), each time another way under load. These tests compare the agents, so the adapter's copy of the bridge takes
// one event after the other instead. The SDK agent runs on the bridge as it is: it gives one event after the other itself.
const bridge = await readFile(new URL("../bridge/bridge.mjs", import.meta.url), "utf8");
const SIDE_BY_SIDE = 'return onAgent(ev, from).catch((e) => log("handler failed", e));';
assert.ok(bridge.includes(SIDE_BY_SIDE), "bridge.mjs no longer has the line the tests replace");
const IN_TURN = 'return (globalThis.handled = Promise.resolve(globalThis.handled).then(() => onAgent(ev, from)).catch((e) => log("handler failed", e)));';
/** For makeWorld's replace, of the adapter. */
export const BRIDGE_IN_TURN = { "bridge.mjs": { text: bridge.replace(SIDE_BY_SIDE, () => IN_TURN) } };

/** The items and, inside a subagent's card, its steps. */
export const cards = (items) => items.flatMap((i) => [i, ...cards(i.children ?? [])]);
/** Each tool card by name and status, and the steps inside it. */
export const named = (items) => items.filter((i) => i.kind === "tool").map((i) => [i.name ?? i.title, i.status, ...(i.children ? [named(i.children)] : [])]);

// The differences that stay in both tests. Each takes it out of both sides.
export const SAME_FOR_BOTH = [
  { why: "the SDK agent's cards carry no _meta but a subagent's parent, which is all the view reads there",
    drop: (seen) => cards(seen.items).forEach((item) => {
      const parentToolUseId = item._meta?.claudeCode?.parentToolUseId;
      delete item._meta;
      if (parentToolUseId) item._meta = { claudeCode: { parentToolUseId } };
    }) },
  { why: "mcp, remote-control and plugin are the adapter's own commands, not Claude Code's",
    drop: (seen) => (seen.commands = seen.commands.filter((c) => !["mcp", "remote-control", "plugin"].includes(c.name))) },
];

/** Every message the view has got, those of hello's history first. */
export const received = (view) => view.frames.map((f) => JSON.parse(f)).flatMap((m) => (m.t === "hello" ? m.history : [m]));

/** What the view ends up with; ids of requests go by their order, and the folder and the session are each run's own. */
export async function reduced(view, { cwd, sessionId }, more = {}) {
  // The adapter learns the kinds of the commands later; they may have come before the view connected, too.
  const listed = (m) => m.t === "update" && m.update.sessionUpdate === "available_commands_update" && m.update.availableCommands.every((c) => c.kind);
  await view.seen((m) => (m.t === "hello" ? m.history.some(listed) : listed(m)), "the commands");
  const transcript = new Transcript();
  received(view).forEach((m) => transcript.apply(m));
  const { items, plan, usage, cost, mode, config, commands, suggestion } = transcript;
  const ids = new Map();
  const text = JSON.stringify({ items, plan, usage, cost, mode, config, commands, suggestion, ...more }, (key, value) => {
    if (key === "ms") return 0;
    if (key === "id" && ["permission", "question"].some((k) => String(value).length && items.some((i) => i.kind === k && i.id === value))) {
      return ids.get(value) ?? ids.set(value, "request " + (ids.size + 1)).get(value);
    }
    return value;
  });
  return JSON.parse(text.replaceAll(cwd, "{{CWD}}").replaceAll(sessionId, "{{SESSION}}"));
}

/** Both must be the same, once the listed differences are taken out; anything else fails. */
export function assertSame(adapter, sdk, differences) {
  const [theirs, ours] = [structuredClone(adapter), structuredClone(sdk)];
  for (const { drop } of differences) {
    drop(theirs, "adapter");
    drop(ours, "sdk");
  }
  const differ = Object.keys(theirs).filter((key) => !isDeepStrictEqual(ours[key], theirs[key]));
  for (const key of differ) assert.deepStrictEqual(ours[key], theirs[key], key + " (all that differ: " + differ + ")");
}
