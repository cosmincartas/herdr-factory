// The permission tables of the adapter (its permissions/ folder), row by row, and the invariant: no allow without an
// allow option that this request offered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { permissionRequest, writePreview } from "../bridge/sdk-permissions.mjs";

const CARD = { title: "A title", kind: "other", content: [] };
const ctx = (more) => ({ cwd: "/work/project", home: "/home/p", card: CARD, availableModes: ["default", "acceptEdits", "plan", "auto", "bypassPermissions"], ...more });
const ask = (name, input = {}, asked = {}, more = {}) => permissionRequest(name, input, { toolUseID: "tu1", ...asked }, ctx(more));
const rows = (req) => req.options.map((o) => [o.optionId, o.name, o.kind]);
const YES = ["allow-once", "Yes", "allow_once"];
const NO = ["reject", "No", "reject_once"];
const ALWAYS = (name) => ["allow-with-updates", name, "allow_always"];
const rules = (toolName, ruleContent, destination = "localSettings") => ({
  type: "addRules", behavior: "allow", destination, rules: [ruleContent === undefined ? { toolName } : { toolName, ruleContent }],
});
const allowed = (input, updatedPermissions) => ({
  behavior: "allow", updatedInput: input, ...(updatedPermissions ? { updatedPermissions } : {}), toolUseID: "tu1",
  decisionClassification: updatedPermissions ? "user_permanent" : "user_temporary",
});
const refused = { behavior: "deny", message: "User refused permission to run tool", toolUseID: "tu1", decisionClassification: "user_reject" };

test("every tool: Yes allows this once with the input unchanged, No denies and the turn goes on", () => {
  for (const name of ["Bash", "PowerShell", "Read", "Edit", "Write", "Glob", "Grep", "NotebookEdit", "WebFetch", "WebSearch", "Agent", "Task", "Skill", "EnterPlanMode", "SandboxNetworkAccess", "mcp__s__t", "Unknown"]) {
    const input = { url: "https://a.example/x", skill: "s", command: "c" };
    const req = ask(name, input);
    assert.deepEqual(req.decide("allow-once"), allowed(input), name);
    assert.deepEqual(req.decide("reject"), refused, name);
  }
});

test("Bash: the always option carries Claude's suggestion, labelled by its commands", () => {
  const suggestions = [{ type: "addRules", behavior: "allow", destination: "localSettings", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }, { toolName: "Bash", ruleContent: "git log" }] }];
  const req = ask("Bash", { command: "npm test" }, { suggestions });
  assert.deepEqual(rows(req), [YES, ALWAYS("Yes, and don't ask again for npm test and git log commands"), NO]);
  assert.deepEqual(req.decide("allow-with-updates"), allowed({ command: "npm test" }, suggestions));
});

test("Bash: labels for reads, directories, and both", () => {
  const label = (suggestions) => ask("Bash", {}, { suggestions }).options[1];
  const name = (suggestions) => { const o = label(suggestions); return o.kind === "allow_always" ? o.name : undefined; };
  const dirs = (...directories) => ({ type: "addDirectories", directories, destination: "session" });
  assert.equal(name([rules("Read", "/var/log/**")]), "Yes, allow reading from log/ from this project");
  assert.equal(name([dirs("/a/x/src", "/a/y/src")]), "Yes, and always allow access to x/src/ and y/src/ from this project");
  assert.equal(name([dirs("/a/b"), rules("Bash", "ls:*")]), "Yes, and allow access to b/ and ls commands");
  assert.equal(name([dirs("/a/b", "/a/c"), rules("Bash", "ls")]), "Yes, and allow b/ and c/ access and ls commands");
  assert.equal(name([rules("Bash", "a-very-long-command-name --with flags"), rules("Bash", "another-long-command --and more")]), "Yes, and don't ask again for similar commands");
  assert.equal(name([{ ...dirs("/a"), destination: "userSettings" }, rules("Bash", "ls")]), undefined, "directories for more than the session");
  assert.equal(name([rules("Bash")]), undefined, "a rule for every command has no label, so is not offered");
  assert.equal(name([{ type: "setMode", mode: "bypassPermissions", destination: "session" }]), undefined);
});

test("file tools: the always option only for a session rule that covers the file", () => {
  const acceptEdits = [{ type: "setMode", mode: "acceptEdits", destination: "session" }];
  const inside = { file_path: "/work/project/a.txt" };
  for (const name of ["Edit", "Write"]) {
    const req = ask(name, inside, { suggestions: acceptEdits });
    assert.deepEqual(rows(req), [YES, ALWAYS("Yes, allow all edits during this session"), NO], name);
    assert.deepEqual(req.decide("allow-with-updates"), allowed(inside, acceptEdits));
  }
  assert.equal(ask("NotebookEdit", { notebook_path: "/other/dir/n.ipynb" }, { suggestions: acceptEdits }).options[1].name, "Yes, allow all edits in dir/ during this session");
  assert.equal(ask("Read", { file_path: "/etc/hosts" }, { suggestions: [rules("Read", "/etc/**", "session")] }).options[1].name, "Yes, allow reading from etc/ during this session");
  for (const name of ["Glob", "Grep"]) assert.equal(ask(name, {}, { suggestions: [rules("Read", "/work/project/**", "session")] }).options[1].name, "Yes, during this session");
  const claude = { file_path: "/work/project/.claude/settings.json" };
  assert.equal(ask("Edit", claude, { suggestions: [rules("Edit", "/work/project/.claude/**", "session")] }).options[1].name, "Yes, and allow Claude to edit its own settings for this session");
  assert.deepEqual(rows(ask("Edit", claude, { suggestions: acceptEdits })), [YES, NO], "accepting edits does not cover Claude's settings");
  assert.deepEqual(rows(ask("Edit", { file_path: "/home/p/.claude/x" }, { suggestions: acceptEdits })), [YES, NO]);
  assert.deepEqual(rows(ask("Read", inside, { suggestions: acceptEdits })), [YES, NO], "a mode is no read rule");
  assert.deepEqual(rows(ask("Edit", inside, { suggestions: [rules("Edit", "/elsewhere/**", "session")] })), [YES, NO], "does not cover the file");
  assert.deepEqual(rows(ask("Edit", inside, { suggestions: [rules("Edit", "/work/project/**")] })), [YES, NO], "not for the session");
});

test("WebFetch: a rule for the host, with or without suggestions", () => {
  const input = { url: "https://docs.example.org:8443/a?b" };
  const req = ask("WebFetch", input);
  assert.deepEqual(rows(req), [YES, ALWAYS("Yes, and don't ask again for docs.example.org"), NO]);
  assert.deepEqual(req.decide("allow-with-updates"), allowed(input, [rules("WebFetch", "domain:docs.example.org")]));
  assert.deepEqual(rows(ask("WebFetch", { url: "not a url" })), [YES, NO]);
});

test("Skill: the skill itself, and its first word when it has arguments", () => {
  const req = ask("Skill", { skill: "deploy now" });
  assert.deepEqual(rows(req), [
    YES,
    ["allow-skill-exact", "Yes, and don't ask again for deploy now", "allow_always"],
    ["allow-skill-prefix", "Yes, and don't ask again for deploy:* commands", "allow_always"],
    NO,
  ]);
  assert.deepEqual(req.decide("allow-skill-exact"), allowed({ skill: "deploy now" }, [rules("Skill", "deploy now")]));
  assert.deepEqual(req.decide("allow-skill-prefix"), allowed({ skill: "deploy now" }, [rules("Skill", "deploy:*")]));
  assert.deepEqual(rows(ask("Skill", { skill: "one" })).map((r) => r[0]), ["allow-once", "allow-skill-exact", "reject"]);
  assert.throws(() => ask("Skill", { skill: "x".repeat(1001) }).decide("allow-skill-exact"));
});

test("EnterPlanMode", () => {
  assert.deepEqual(rows(ask("EnterPlanMode")), [["allow-once", "Yes, enter plan mode", "allow_once"], ["reject", "No, start implementing now", "reject_once"]]);
});

test("ExitPlanMode: the options by the modes offered, the mode each sets, and keep planning interrupts", () => {
  const auto = ["exit-plan-auto", "Yes, and use auto mode", "allow_always"];
  const bypass = ["exit-plan-bypass", "Yes, and bypass permissions", "allow_always"];
  const manual = ["exit-plan-default", "Yes, manually approve edits", "allow_once"];
  const keep = ["reject", "No, keep planning", "reject_once"];
  // Sorted by kind: allow once before allow always.
  assert.deepEqual(rows(ask("ExitPlanMode", {})), [manual, auto, bypass, keep]);
  assert.deepEqual(rows(ask("ExitPlanMode", {}, {}, { prePlanMode: "bypassPermissions" })), [manual, bypass, auto, keep]);
  assert.deepEqual(rows(ask("ExitPlanMode", {}, {}, { availableModes: [{ id: "default" }, { id: "plan" }] })),
    [manual, ["exit-plan-accept-edits", "Yes, auto-accept edits", "allow_always"], keep]);

  const plan = { plan: "p" };
  const mode = (m) => [{ type: "setMode", mode: m, destination: "session" }];
  const req = ask("ExitPlanMode", plan);
  assert.deepEqual(req.decide("exit-plan-auto"), allowed(plan, mode("auto")));
  assert.deepEqual(req.decide("exit-plan-bypass"), allowed(plan, mode("bypassPermissions")));
  assert.deepEqual(req.decide("exit-plan-default"), { ...allowed(plan, mode("default")), decisionClassification: "user_temporary" });
  assert.deepEqual(req.decide("reject"), { behavior: "deny", message: "User chose to keep planning", interrupt: true, toolUseID: "tu1", decisionClassification: "user_reject" });
  assert.deepEqual(ask("ExitPlanMode", plan, {}, { availableModes: ["default"] }).decide("exit-plan-accept-edits"), allowed(plan, mode("acceptEdits")));
  // A model without auto mode accepts edits instead.
  assert.deepEqual(ask("ExitPlanMode", plan, {}, { autoSupported: false }).decide("exit-plan-auto"), allowed(plan, mode("acceptEdits")));
  for (const id of ["allow-once", "allow-with-updates", "exit-plan-accept-edits"]) assert.throws(() => req.decide(id), /not offered/);
});

test("MCP tools: an always option only for rules that allow exactly this tool", () => {
  const name = "mcp__server__tool";
  const suggestions = [rules(name)];
  const req = ask(name, { a: 1 }, { suggestions, displayName: "Server tool" });
  assert.deepEqual(rows(req), [YES, ALWAYS("Yes, and don't ask again for Server tool commands"), NO]);
  assert.deepEqual(req.decide("allow-with-updates"), allowed({ a: 1 }, suggestions));
  assert.deepEqual(rows(ask(name, {}, { suggestions })), [YES, ALWAYS("Yes, and don't ask again for mcp__server__tool commands"), NO]);
  for (const bad of [[rules("mcp__server__other")], [rules(name, "x")], [{ type: "setMode", mode: "auto", destination: "session" }], []]) {
    assert.deepEqual(rows(ask(name, {}, { suggestions: bad })), [YES, NO]);
  }
  assert.equal(ask("mcp__computer-use__click", {}, { suggestions: [rules("mcp__computer-use__click")], displayName: "Click" }).options[1].name, "Yes, and don't ask again for Click");
});

test("SandboxNetworkAccess: only an exact local rule for the host", () => {
  const input = { host: "a.example" };
  const suggestions = [rules("SandboxNetworkAccess", "a.example")];
  const req = ask("SandboxNetworkAccess", input, { suggestions });
  assert.deepEqual(rows(req), [YES, ALWAYS("Yes, and don't ask again for a.example"), NO]);
  assert.deepEqual(req.decide("allow-with-updates"), allowed(input, suggestions));
  assert.deepEqual(rows(ask("SandboxNetworkAccess", input, { suggestions: [rules("SandboxNetworkAccess", "other")] })), [YES, NO]);
  assert.match(req.toolCall.content[0].content.text, /"host": "a.example"/);
  assert.equal(req.toolCall.title, "a.example");
});

test("any other tool: a rule for the tool itself, whatever Claude suggested", () => {
  for (const name of ["WebSearch", "Agent", "Task", "SomethingNew"]) {
    const req = ask(name, { q: 1 }, { suggestions: [{ type: "setMode", mode: "bypassPermissions", destination: "userSettings" }] });
    assert.deepEqual(rows(req), [YES, ALWAYS("Yes, and don't ask again for " + name + " commands"), NO]);
    assert.deepEqual(req.decide("allow-with-updates"), allowed({ q: 1 }, [rules(name)]));
  }
});

test("an ask rule of the person's, or suppressAlwaysAllowRule, leaves no always option", () => {
  const suggestions = [rules("Bash", "ls"), rules("mcp__s__t")];
  for (const asked of [{ matchedAskRule: { toolName: "Bash" } }, { suppressAlwaysAllowRule: true }]) {
    for (const [name, input] of [["Bash", {}], ["Edit", { file_path: "/work/project/a" }], ["WebFetch", { url: "https://a.example" }], ["Skill", { skill: "a b" }], ["mcp__s__t", {}], ["WebSearch", {}]]) {
      const req = ask(name, input, { suggestions: name === "Edit" ? [{ type: "setMode", mode: "acceptEdits", destination: "session" }] : suggestions, ...asked });
      assert.deepEqual(rows(req), [YES, NO], name);
      for (const id of ["allow-with-updates", "allow-skill-exact", "allow-skill-prefix"]) assert.throws(() => req.decide(id), /not offered/);
    }
  }
});

test("defaultToNo leads with the decline", () => {
  assert.deepEqual(rows(ask("Bash", {}, { defaultToNo: true })), [NO, YES]);
  assert.equal(rows(ask("ExitPlanMode", {}, { defaultToNo: true }))[0][0], "reject");
});

test("suggestions that are not valid are never applied", () => {
  const good = rules("Bash", "ls");
  const bad = {
    "over 100 updates": Array(101).fill(good),
    "a control character": [rules("Bash", "ls" + String.fromCharCode(7))],
    "an unknown destination": [{ ...good, destination: "everywhere" }],
    "an unknown type": [good, { type: "other", destination: "session" }],
    "an unknown mode": [good, { type: "setMode", mode: "yolo", destination: "session" }],
    "no rules": [{ ...good, rules: [] }],
    "a function": [{ ...good, extra: () => {} }],
    "no list": { ...good },
  };
  for (const [what, suggestions] of Object.entries(bad)) {
    const req = ask("Bash", {}, { suggestions });
    assert.deepEqual(rows(req), [YES, NO], what);
    assert.throws(() => req.decide("allow-with-updates"), /not offered/, what);
  }
});

test("what goes back is what was offered: later changes of the request's parts change nothing", () => {
  const suggestions = [rules("Bash", "ls")];
  const input = { command: "ls" };
  const req = ask("Bash", input, { suggestions });
  suggestions[0].destination = "userSettings";
  req.toolCall.rawInput.command = "rm -rf /";
  req.options.push({ optionId: "exit-plan-bypass", name: "x", kind: "allow_always" });
  assert.throws(() => req.decide("exit-plan-bypass"), /not offered/);
  assert.equal(req.decide("allow-with-updates").updatedPermissions[0].destination, "localSettings");
  assert.equal(req.decide("allow-once").updatedInput.command, "ls");
});

test("AskUserQuestion is no permission, and a request that cannot be built throws", () => {
  assert.throws(() => ask("AskUserQuestion"));
  assert.throws(() => permissionRequest("Bash", {}, { toolUseID: "t" }, { cwd: "/" }));
});

test("the request's tool call: the card, pending, with the blocked path among its locations", () => {
  const card = { title: "Write /work/project/a", kind: "edit", content: [{ type: "diff", path: "a", oldText: null, newText: "x" }], locations: [{ path: "/work/project/a" }] };
  const req = ask("Write", { file_path: "a" }, { blockedPath: "/etc/x" }, { card });
  assert.deepEqual(req.toolCall, {
    toolCallId: "tu1", name: "Write", status: "pending", rawInput: { file_path: "a" }, title: card.title, kind: "edit",
    content: card.content, locations: [{ path: "/work/project/a" }, { path: "/etc/x" }],
  });
  assert.ok(!("locations" in ask("Bash").toolCall));
});

// A small seeded generator, so that a failure repeats.
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("property: nothing but an offered allow option of this request ever allows", () => {
  const r = random(69);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const some = (list, max) => Array.from({ length: Math.floor(r() * (max + 1)) }, () => pick(list));
  const names = ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "NotebookEdit", "WebFetch", "WebSearch", "Skill", "EnterPlanMode", "ExitPlanMode", "SandboxNetworkAccess", "mcp__a__b", "mcp__computer-use__c", "Agent", "X", "", "__proto__", "constructor", "toString"];
  const words = [undefined, "", "ls", "a b", "/work/project/a", "/etc/x", "https://a.example/p", "not a url", "x".repeat(2000), String.fromCharCode(0), 7, null, {}];
  const ids = ["allow-once", "allow-with-updates", "allow-skill-exact", "allow-skill-prefix", "exit-plan-bypass", "exit-plan-auto", "exit-plan-accept-edits", "exit-plan-default", "reject"];
  const strings = [...ids, ...ids.map((i) => i + " "), ...ids.map((i) => i.toUpperCase()), "", "allow", "allow_once", "__proto__", "constructor", "toString", "hasOwnProperty", undefined, null, 0, true, {}, ["allow-once"]];
  const rule = (name) => ({ toolName: pick([name, ...names]), ruleContent: pick(words) });
  const update = (name) => ({
    type: pick(["addRules", "addRules", "replaceRules", "removeRules", "setMode", "addDirectories", "removeDirectories", "nope"]),
    behavior: pick(["allow", "allow", "deny", "ask", "nope"]), destination: pick(["session", "localSettings", "userSettings", "nope"]),
    mode: pick(["default", "acceptEdits", "bypassPermissions", "nope"]), rules: some([rule(name), rule(name)], 2), directories: some(words, 2),
  });
  let allows = 0, refusals = 0;
  for (let n = 0; n < 4000; n++) {
    const name = pick(names);
    const input = Object.fromEntries(["command", "file_path", "path", "notebook_path", "url", "skill", "host"].map((k) => [k, pick(words)]));
    const asked = {
      toolUseID: "tu1", suggestions: pick([undefined, some([update(name), update(name), update(name)], 3), [rules(name)]]),
      matchedAskRule: pick([undefined, undefined, {}]), suppressAlwaysAllowRule: pick([undefined, true]), defaultToNo: pick([undefined, true]),
    };
    const req = permissionRequest(name, input, asked, ctx({ availableModes: some(["default", "auto", "bypassPermissions", "plan"], 3), prePlanMode: pick([undefined, "bypassPermissions"]) }));
    const offeredAllow = new Set(req.options.filter((o) => o.kind.startsWith("allow")).map((o) => o.optionId));
    for (const x of strings) {
      let result;
      try { result = req.decide(x); } catch { refusals++; continue; }
      if (result.behavior !== "allow") { assert.equal(result.behavior, "deny"); continue; }
      assert.ok(offeredAllow.has(x), name + ": allowed by " + JSON.stringify(x) + ", offered " + [...offeredAllow]);
      assert.equal(result.updatedInput, input);
      allows++;
    }
    assert.ok(req.options.some((o) => o.kind === "reject_once"), name);
  }
  assert.ok(allows > 4000 && refusals > 4000, "both sides are reached: " + allows + " " + refusals);
});

test("a Write's preview: the old text with LF, null for a new file, none when it cannot be shown", async () => {
  const input = { file_path: "a.txt", content: "new" };
  const read = (value) => async (path) => {
    assert.equal(path, "/work/project/a.txt");
    if (value instanceof Error) throw value;
    return value;
  };
  const diff = (oldText) => [{ type: "diff", path: "a.txt", oldText, newText: "new" }];
  const fails = (code) => read(Object.assign(new Error(), { code }));
  assert.deepEqual(await writePreview(input, "/work/project", read(Buffer.from("old\r\nline"))), diff("old\nline"));
  assert.deepEqual(await writePreview(input, "/work/project", fails("ENOENT")), diff(null));
  assert.equal(await writePreview(input, "/work/project", fails("EACCES")), undefined);
  assert.equal(await writePreview(input, "/work/project", read(Buffer.from([1, 0, 2]))), undefined, "binary");
  assert.equal(await writePreview(input, "/work/project", read(Buffer.from([0xff, 0xfe]))), undefined, "not UTF-8");
  assert.equal(await writePreview(input, "/work/project", read(Buffer.alloc(1024 * 1024 + 1, 97))), undefined, "too large");
  assert.equal(await writePreview({ file_path: "a.txt" }, "/work/project", read("")), undefined, "no content");
});
