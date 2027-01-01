// The recorded session's transcript (recordings/resumed.json) resumed through the real ACP adapter and through the SDK
// agent, both on the fake SDK. The view must end up with the same. The adapter finds no transcript file there, so the
// mode and the model it resumes with are not what a real one's would be. The SDK agent waits for each update of a resume,
// and runs on the bridge as it is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { makeWorld } from "./world.mjs";
import { BRIDGE_IN_TURN, SAME_FOR_BOTH, assertSame, cards, named, recordedAnswers, reduced } from "./both.mjs";

const stored = await readFile(new URL("recordings/resumed.json", import.meta.url), "utf8");
const SESSION = "00000000-0000-4000-8000-000000000000";

// Every difference that stays. Anything else fails the test.
const DIFFERENCES = [
  ...SAME_FOR_BOTH,
  { why: "the adapter reads no subagent's transcript on a resume for this view; the SDK agent puts the steps in the card",
    drop: (seen) => {
      seen.items.forEach((item) => delete item.children);
      // The view numbers its items as they come, the steps with them.
      seen.items.forEach((item) => delete item.uid);
    } },
  { why: "the adapter reads the mode from the end of the transcript file, which this test has none of; the SDK agent from the records",
    drop: (seen) => {
      delete seen.mode;
      seen.config = seen.config.map((option) => (option.id === "mode" ? { ...option, currentValue: null } : option));
    } },
];

// The answers of Claude Code's transcript functions, with the world's folder in the paths.
function transcriptAnswers(cwd) {
  const { chain, records, full, subagents } = JSON.parse(stored.replaceAll("{{CWD}}", () => JSON.stringify(cwd).slice(1, -1)));
  const [[agentId, steps]] = Object.entries(subagents);
  return [
    ["importSessionToStore", records],
    ["getSessionMessagesFromStore", full],
    ["listSubagents", [agentId]],
    ["getSubagentMessages", steps],
    // Last: both agents ask for this one first, and wait for it.
    ["getSessionMessages", chain],
  ];
}

// What the recorded Claude Code answered, but for the mode its process was in then: it reports the one it is started in.
const { current_permission_mode, ...init } = recordedAnswers.initializationResult.value;
// A context that holds something, as a conversation's does: the adapter reports an empty one too, the SDK agent not.
const CONTEXT = { totalTokens: 23456, rawMaxTokens: 200000 };
const answers = { ...recordedAnswers, initializationResult: { value: init }, getContextUsage: { value: CONTEXT } };

// A new bridge that resumes the session, and what its first view has once it is there.
async function resume(t, kind) {
  const w = await makeWorld({
    args: ["--resume", SESSION],
    sdkAnswers: { ...answers, getSessionMessages: { hold: true } },
    ...(kind === "adapter" ? { realAdapter: true, replace: BRIDGE_IN_TURN } : { factory: { acpViewAgent: "sdk" } }),
  });
  t.after(() => w.stop());
  const view = await w.view();
  for (const [method, value] of transcriptAnswers(w.cwd)) await w.sdk.answer(method, value);
  const hello = await view.next("hello");
  const session = hello.history.find((m) => m.t === "session") ?? (await view.seen("session"));
  const at = { cwd: w.cwd, sessionId: session.sessionId };
  // Both ask for the context once the session is there.
  const context = (m) => m.t === "usage" && m.update.used === CONTEXT.totalTokens;
  await view.seen((m) => (m.t === "hello" ? m.history.some(context) : context(m)), "the context");
  const seen = await reduced(view, at);
  // What the history before the compaction was read with.
  const linked = JSON.stringify((await w.sdk.called("getSessionMessagesFromStore")).args[1]).replaceAll(w.cwd, "{{CWD}}");
  return { w, view, at, seen, linked };
}

const chain = JSON.parse(stored).chain;
const firstPrompt = JSON.parse(stored).full[0].message.content.find((b) => b.type === "text").text;
const lastPrompt = chain.find((m) => m.type === "user" && Array.isArray(m.message.content)).message.content[0].text;
// As the person sees it: without the reminder Claude Code put in it, and with the session's id as the comparison has it.
const summary = chain[0].message.content.replace(/<system-reminder>[^]*?<\/system-reminder>/, "").replaceAll(SESSION, "{{SESSION}}");
const texts = (items, kind) => items.filter((i) => i.kind === kind).map((i) => i.text);

test("a resumed session gives the view the same through the adapter and through the SDK agent", async (t) => {
  const adapter = await resume(t, "adapter"), sdk = await resume(t, "sdk");
  assert.equal(adapter.at.sessionId, SESSION);
  assert.equal(sdk.at.sessionId, SESSION);
  assert.equal(sdk.linked, adapter.linked);
  assertSame(adapter.seen, sdk.seen, DIFFERENCES);

  // The mode of the person's last message in the records, which the recording was made in.
  const recorded = JSON.parse(stored).records.findLast((r) => r.origin?.kind === "human" && r.permissionMode).permissionMode;
  assert.notEqual(recorded, adapter.seen.mode);
  assert.equal(sdk.seen.mode, recorded);
  assert.equal(sdk.seen.config.find((o) => o.id === "mode").currentValue, recorded);

  assert.equal(sdk.seen.usage.size, CONTEXT.rawMaxTokens);

  // And the session holds what it is there for.
  const { items } = sdk.seen;
  const done = (name) => [name, "completed"];
  const calls = (steps) => [done("Write"), done("Edit"), done("Bash"), done("Read"), ["Read", "failed"], done("AskUserQuestion"),
    ["Agent", "completed", ...steps], done("Bash")];
  assert.deepEqual(named(items), calls([[done("Bash"), done("Read")]]));
  assert.deepEqual(named(adapter.seen.items), calls([]));
  const [diff] = items.find((i) => i.name === "Edit").content;
  assert.deepEqual([diff.type, diff.path, diff.added, diff.removed], ["diff", "{{CWD}}/notes.txt", 1, 1]);
  assert.match(diff.unified, /^-beta$[^]*^\+gamma$/m);
  assert.equal(items.find((i) => i.title === "Read picture.png").content[0].content.type, "image");
  assert.equal(items.find((i) => i.name === "Agent").content[0].content.text, 'notes.txt is 12 bytes, and its contents are two lines: "alpha" and "gamma".');
  // The person's messages, from before the compaction to after it: theirs, and the summary, as with the adapter.
  assert.deepEqual(texts(items, "user"), [firstPrompt, summary, lastPrompt]);
  const claude = texts(items, "agent");
  assert.ok(claude.some((x) => x.startsWith("Step 5 failed")), "from before the compaction");
  assert.ok(claude.at(-1).startsWith("`notes.txt` now holds"), "from after it");
  assert.doesNotMatch(JSON.stringify(cards(items).map((i) => i.text ?? "")), /<(command-name|local-command-stdout|local-command-caveat|system-reminder|task-notification)>/);
});

test("a second view, and a second bridge, have the same session with its messages, each once", async (t) => {
  const first = await resume(t, "sdk");
  assert.equal((await first.w.sdk.query()).options.resume, SESSION);
  assert.deepEqual(texts(first.seen.items, "user"), [firstPrompt, summary, lastPrompt]);
  const calls = cards(first.seen.items).flatMap((i) => i.toolCallId ?? []);
  assert.equal(new Set(calls).size, calls.length, "a card for each call");

  const again = await first.w.view("v2");
  const hello = await again.next("hello");
  assert.equal(hello.sessionId, SESSION);
  assert.deepEqual(await reduced(again, first.at), first.seen);

  await first.w.stop();
  const second = await resume(t, "sdk");
  assert.equal(second.at.sessionId, SESSION);
  assert.deepEqual(second.seen, first.seen);
});
