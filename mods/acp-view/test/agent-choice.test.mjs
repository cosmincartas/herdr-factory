// Which agent the bridge runs: the setting in factory.json of the machine it runs on, and --resume.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chooseAgent } from "../bridge/agent-choice.mjs";
import { makeWorld, until } from "./world.mjs";

const settings = (text) => (path) => {
  assert.equal(path, "/home/me/.config/herdr-factory/factory.json");
  if (text === null) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
  return text;
};
const choose = (text, resume) => chooseAgent({ home: "/home/me", read: settings(text), resume });

test("only the string \"sdk\" chooses the SDK agent; anything else is the adapter, and the reason names it", () => {
  assert.equal(choose('{"acpViewAgent":"sdk"}').kind, "sdk");
  for (const [text, why] of [[null, /no .*factory\.json/], ["{}", /no acpViewAgent/], ['{"acpViewAgent":"adapter"}', /acpViewAgent/],
    ['{"acpViewAgent":"SDK"}', /"SDK"/], ['{"acpViewAgent":true}', /true/], ["null", /no acpViewAgent/], ["{oops", /can't read/]]) {
    const got = choose(text);
    assert.equal(got.kind, "adapter", String(text));
    assert.match(got.why, why, String(text));
  }
});

test("--resume uses the adapter, also with the setting on", () => {
  const got = choose('{"acpViewAgent":"sdk"}', "0b2e");
  assert.equal(got.kind, "adapter");
  assert.match(got.why, /--resume/);
});

// --- the bridge -----------------------------------------------------------------------------------------------------

// Each agent only says which one it is.
const agent = (name) => ({ text: `export function createAgent({ emit }) {
  return { start: async () => emit({ t: "session", sessionId: "${name}", cwd: "", agent: { name: "${name}" }, modes: null, models: null, configOptions: null }), stop() {}, close() {} };
}` });
const replace = { "acp-agent.mjs": agent("adapter"), "sdk-agent.mjs": agent("sdk") };

async function run(t, options) {
  const w = await makeWorld(options);
  t.after(() => w.stop());
  const view = await w.view();
  const hello = await view.next("hello");
  const sessionId = hello.sessionId ?? (await view.next("session")).sessionId;
  const log = await until(async () => { const text = await readFile(w.log, "utf8"); return /agent: /.test(text) && text; }, "line of the agent in the log");
  return { sessionId, log };
}

for (const [name, options, expected, line] of [
  ["without a setting", {}, "adapter", /agent: adapter \(no .*factory\.json\)/],
  ["with the setting on", { factory: { acpViewAgent: "sdk" } }, "sdk", /agent: sdk \(acpViewAgent in /],
  ["with a setting that can't be read", { factory: "{oops" }, "adapter", /agent: adapter \(can't read /],
  ["with the setting on and --resume", { factory: { acpViewAgent: "sdk" }, args: ["--resume", "0b2e"] }, "adapter", /agent: adapter \(--resume/],
]) {
  test("the bridge " + name + " runs the " + expected + " agent and says so in its log", async (t) => {
    const got = await run(t, { replace, ...options });
    assert.equal(got.sessionId, expected);
    assert.match(got.log, line);
  });
}

test("with the setting off, the bridge loads nothing of the SDK agent", async (t) => {
  const got = await run(t, { replace: { ...replace, "sdk-agent.mjs": { text: 'throw new Error("loaded");' } } });
  assert.equal(got.sessionId, "adapter");
});
