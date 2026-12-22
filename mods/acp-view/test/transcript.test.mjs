// node --test mods/acp-view/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Herdr loads these as modules without a package.json; import them the same way.
const url = async (name, swap = (s) => s) =>
  "data:text/javascript," + encodeURIComponent(swap(await readFile(new URL("../" + name, import.meta.url), "utf8")));
const questions = await url("questions.js");
const { Transcript } = await import(await url("transcript.js", (s) => s.replace('"./questions.js"', () => JSON.stringify(questions))));
const { rows, gapBefore, groupTitle, diffStat, duration, turnTokens } = await import(await url("groups.js"));
const { segments, fence, diffRanges, editorLanguage } = await import(await url("segments.js"));

const update = (u) => ({ t: "update", update: u });
const call = (toolCallId, kind, rest = {}, parent) => update({
  sessionUpdate: "tool_call", toolCallId, kind, status: "completed", title: toolCallId,
  _meta: { claudeCode: { toolName: "X", ...(parent ? { parentToolUseId: parent } : {}) } }, ...rest,
});
const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const play = (...evs) => { const t = new Transcript(); for (const e of evs) t.apply(e); return t; };

test("a subagent's calls go inside its card and stay there", () => {
  const t = play(call("task", "think"), call("a", "read", {}, "task"), call("b", "execute", {}, "task"), call("c", "read"),
    // A later update without the parent must not move the call.
    update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "failed", _meta: { claudeCode: { toolName: "X" } } }));
  assert.deepEqual(t.items.map((i) => i.toolCallId), ["task", "c"]);
  assert.deepEqual(t.items[0].children.map((i) => [i.toolCallId, i.status]), [["a", "failed"], ["b", "completed"]]);
});

test("a call whose parent is unknown still shows", () => {
  assert.deepEqual(play(call("a", "read", {}, "gone")).items.map((i) => i.toolCallId), ["a"]);
});

test("rows: reads and searches in a row fold, other items split them", () => {
  const t = play(call("r1", "read"), call("r2", "read"), call("s1", "search"), say("hi"), call("r3", "read"), call("x", "execute"));
  const r = rows(t.items);
  assert.deepEqual(r.map((x) => x.kind), ["group", "agent", "tool", "tool"]);
  assert.equal(groupTitle(r[0].items), "Read 2 files, 1 search");
});

test("rows: a failed read stays a card, and a group keeps its id as it grows", () => {
  const t = play(call("r1", "read"), call("r2", "read"));
  const id = rows(t.items)[0].uid;
  t.apply(call("r3", "read"));
  assert.equal(rows(t.items)[0].uid, id);
  t.apply(call("r4", "read", { status: "failed" }));
  assert.deepEqual(rows(t.items).map((x) => x.kind), ["group", "tool"]);
});

test("groupTitle counts a file read twice once", () => {
  const at = { locations: [{ path: "/a" }] };
  assert.equal(groupTitle(play(call("1", "read", at), call("2", "read", at)).items), "Read 1 file");
});

test("diffStat sums the diffs, and is null without counts", () => {
  assert.deepEqual(diffStat({ content: [{ type: "diff", added: 3, removed: 1 }, { type: "diff", added: 2, removed: 0 }] }), { added: 5, removed: 1 });
  assert.equal(diffStat({ content: [{ type: "diff", unified: "" }] }), null);
  assert.equal(diffStat({}), null);
});

test("a plan is replaced, cleared when empty, and goes with the message after it is done", () => {
  const plan = (...s) => update({ sessionUpdate: "plan", entries: s.map((status) => ({ content: "x", status })) });
  const t = play(plan("completed", "pending"), { t: "user", text: "go on" });
  assert.equal(t.plan.length, 2);
  t.apply(plan("completed", "completed"));
  assert.equal(t.plan.length, 2);
  t.apply({ t: "user", text: "next" });
  assert.equal(t.plan, null);
  t.apply(plan("pending"));
  t.apply(plan());
  assert.equal(t.plan, null);
  assert.deepEqual(t.items.map((i) => i.kind), ["user", "user"]);
});

test("a turn's footer has its last reply, time and stop reason", () => {
  const t = play({ t: "user", text: "q" }, say("first"), call("x", "execute"), say("last"), { t: "turn_end", stopReason: "end_turn", ms: 1200, usage: null });
  const end = t.items.at(-1);
  assert.deepEqual([end.kind, end.reply, end.ms, end.note], ["turn", "last", 1200, null]);
  // Nothing said this turn: no Copy with the turn before's reply. An older bridge sends no ms.
  t.apply({ t: "user", text: "q2" });
  t.apply({ t: "turn_end", stopReason: "cancelled" });
  assert.deepEqual([t.items.at(-1).reply, t.items.at(-1).ms, t.items.at(-1).note], ["", null, "Stopped."]);
});

test("suggestions come, are withdrawn, and end with the next message", () => {
  const s = (...texts) => update({ sessionUpdate: "prompt_suggestions_update", suggestions: texts.map((text) => ({ prompt: [{ type: "text", text }] })) });
  const t = play(s("write the tests"));
  assert.equal(t.suggestion, "write the tests");
  t.apply(s());
  assert.equal(t.suggestion, null);
  t.apply(s("again"));
  t.apply({ t: "user", text: "no" });
  assert.equal(t.suggestion, null);
});

test("notices become banners", () => {
  const t = play(update({ sessionUpdate: "notice", severity: "warning", title: "T", description: "D" }));
  assert.deepEqual({ ...t.items[0], uid: 0 }, { kind: "banner", severity: "warning", title: "T", description: "D", uid: 0 });
});

test("duration and turnTokens", () => {
  assert.deepEqual([300, 48000, 84000, 3780000].map(duration), ["<1s", "48s", "1m 24s", "1h 03m"]);
  assert.deepEqual(turnTokens({ inputTokens: 10, cachedReadTokens: 80, cachedWriteTokens: 10, outputTokens: 5 }), { input: 100, output: 5, cached: 80 });
  assert.equal(turnTokens({ inputTokens: 0, outputTokens: 0 }), null);
  assert.equal(turnTokens(null), null);
});

test("/clear empties the transcript, and the new session's events follow", () => {
  const plan = update({ sessionUpdate: "plan", entries: [{ content: "x", status: "pending" }] });
  const t = play({ t: "session", sessionId: "a" }, { t: "user", text: "q" }, say("r"), plan, { t: "cleared" }, { t: "session", sessionId: "b" });
  assert.deepEqual([t.items.length, t.plan, t.session.sessionId], [0, null, "b"]);
});

test("gapBefore: steps sit together, open cards and text get room", () => {
  const [tool, group, agent, user, turn] = ["tool", "group", "agent", "user", "turn"].map((kind) => ({ kind }));
  assert.equal(gapBefore(undefined, user), 0);
  assert.equal(gapBefore(tool, group), 4);
  assert.equal(gapBefore(tool, group, (x) => x === tool), 10);
  assert.deepEqual([gapBefore(tool, agent), gapBefore(agent, tool), gapBefore(agent, turn), gapBefore(turn, user)], [16, 16, 10, 28]);
});

test("segments: code blocks stand on their own, closed or still being written", () => {
  assert.deepEqual(segments("a\n\n```JS title=x\nlet a;\n\n```\nb\n~~~\n```\n"), [
    { kind: "md", text: "a\n" },
    { kind: "code", lang: "js", indent: 0, src: "let a;", closed: true },
    { kind: "md", text: "b" },
    { kind: "code", lang: "", indent: 0, src: "```", closed: false },
  ]);
  assert.deepEqual(segments("```mermaid\ngraph TD\n```"), [{ kind: "mermaid", src: "graph TD", closed: true }]);
  // Inline code that starts a line isn't a block.
  assert.deepEqual(segments("```a``` b").map((s) => s.kind), ["md"]);
});

test("segments: a block in a list item takes the item's indent off, and the list goes on", () => {
  assert.deepEqual(segments("1. one\n   ```sh\n   if a\n     b\n   ```\n   more\n2. two"), [
    { kind: "md", text: "1. one" },
    { kind: "code", lang: "sh", indent: 3, src: "if a\n  b", closed: true },
    { kind: "md", text: "more", indent: 3 },
    { kind: "md", text: "2. two" },
  ]);
});

test("fence outlasts the backticks inside it", () => {
  assert.equal(fence("sh", "ls"), "```sh\nls\n```");
  assert.equal(fence("", "````x"), "`````\n````x\n`````");
});

test("diffRanges joins neighbouring lines of the same sign", () => {
  const text = fence("diff", "@@\n a\n-b\n+c\n+d\n e");
  assert.deepEqual(diffRanges(text).map((r) => [r.sign, text.slice(r.start, r.end)]), [["-", "-b"], ["+", "+c\n+d"]]);
});

test("editorLanguage", () => {
  assert.deepEqual(["tsx", "sh", "go", "", "constructor"].map(editorLanguage), ["javascript", "bash", "go", "text", "constructor"]);
});
