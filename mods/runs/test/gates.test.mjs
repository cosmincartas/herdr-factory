// node --test mods/runs/test/gates.test.mjs   The approval gates: their settings file and their instructions, in temp folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gateSettings, gatesFor, parseGates, setGate } from "../helper/gates.mjs";
import { FOLDER, RULES, brief, loadRunbooks, parseRunbook, stageTexts } from "../helper/runbooks.mjs";

const all = await loadRunbooks();
const byName = (name) => all.find((r) => r.name === name);
const FACTS = Object.fromEntries(["run", "dir", "ref", "url", "task", "code", "worktree", "branch", "base", "gates"].map((k) => [k, "<" + k + ">"]));
const fill = (text) => text.replace(/\{\{(\w+)\}\}/g, (_all, k) => FACTS[k]);
const BROKEN = ["{", "[]", "{}", '{"version":2,"gates":{}}', '{"version":1}', '{"version":1,"gates":[]}', '{"version":1,"gates":{"bug":true}}', '{"version":1,"gates":{"docs":{"x":"yes"}}}'];

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "gates-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, "herdr-factory", "gates.json") };
}
const put = async (file, text) => { await mkdir(join(file, ".."), { recursive: true }); await writeFile(file, text); };
const on = (gates) => JSON.stringify({ version: 1, gates });

test("gates: the runbooks declare three, and no file means all off", async (t) => {
  const { file } = await folder(t), found = await gateSettings(all, file);
  assert.deepEqual([found.file, found.error], [file, null]);
  assert.deepEqual(found.runbooks.map((r) => [r.name, r.title, r.error, r.gates]), [
    ["bug", "Fix a bug", null, [{ id: "fix", title: "Fix path", stage: "diagnose", file: "fix.md", on: false }]],
    ["feature", "Build a feature", null, [{ id: "specs", title: "Specs", stage: "scope", file: "criteria.md", on: false }, { id: "plan", title: "Implementation plan", stage: "design", file: "plan.md", on: false }]],
  ]);
  for (const r of all) assert.deepEqual(await gatesFor(r, file), []);
});

test("gates: a file that can't be used is said, refuses the runbooks with gates, and is never written over", async (t) => {
  const { file } = await folder(t);
  for (const text of BROKEN) {
    assert.ok(parseGates(text).error, text);
    await put(file, text);
    for (const name of ["feature", "bug"]) await assert.rejects(gatesFor(byName(name), file), /gates\.json can't be used: .*Fix it or move it away; until then nothing is written to it\.$/);
    for (const name of ["docs", "hunt", "investigate"]) assert.deepEqual(await gatesFor(byName(name), file), []);
    await assert.rejects(setGate(byName("feature"), "plan", true, file), /can't be used/);
    assert.equal(await readFile(file, "utf8"), text);
    const found = await gateSettings(all, file);
    assert.match(found.error, /can't be used/);
    assert.deepEqual(found.runbooks.flatMap((r) => r.gates.map((g) => g.on)), [null, null, null]);
  }
});

test("gates: the first write makes the file, a later one keeps what else is in it", async (t) => {
  const { dir, file } = await folder(t);
  await setGate(byName("feature"), "plan", true, file);
  assert.equal(await readFile(file, "utf8"), JSON.stringify({ version: 1, gates: { feature: { plan: true } } }, null, 2) + "\n");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  await put(file, JSON.stringify({ version: 1, note: "mine", gates: { feature: { plan: true }, docs: { x: false } } }));
  await setGate(byName("feature"), "specs", true, file);
  await setGate(byName("feature"), "plan", false, file);
  await setGate(byName("bug"), "fix", true, file);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { version: 1, note: "mine", gates: { feature: { plan: false, specs: true }, docs: { x: false }, bug: { fix: true } } });
  assert.deepEqual(await gatesFor(byName("feature"), file), ["specs"]);
  await assert.rejects(setGate(byName("bug"), "plan", true, file), /has no gate "plan"/);
  await assert.rejects(setGate(byName("docs"), "fix", true, file), /has no gate/);
  assert.deepEqual(await readdir(join(dir, "herdr-factory")), ["gates.json"]); // no temp file left
});

test("gates: one that is on and not declared refuses that runbook only; off it is ignored", async (t) => {
  const { file } = await folder(t);
  await put(file, on({ feature: { gone: true, specs: true }, bug: { gone: false } }));
  await assert.rejects(gatesFor(byName("feature"), file), /switches on the gate "gone" of feature/);
  assert.deepEqual(await gatesFor(byName("bug"), file), []);
  const found = await gateSettings(all, file);
  assert.equal(found.error, null);
  assert.deepEqual(found.runbooks.map((r) => [r.name, !!r.error, r.gates.map((g) => g.on)]), [["bug", false, [false]], ["feature", true, [true, false]]]);
});

test("gates: a runbook with an unknown gate switched on isn't written; the others are", async (t) => {
  const { file } = await folder(t), text = on({ feature: { gone: true } });
  await put(file, text);
  await assert.rejects(setGate(byName("feature"), "plan", true, file), /switches on the gate "gone" of feature/);
  assert.equal(await readFile(file, "utf8"), text);
  await setGate(byName("bug"), "fix", true, file);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).gates, { feature: { gone: true }, bug: { fix: true } });
});

test("gates: switches set at the same time are all kept", async (t) => {
  const { dir, file } = await folder(t);
  await put(file, on({}));
  await Promise.all([setGate(byName("feature"), "specs", true, file), setGate(byName("feature"), "plan", true, file), setGate(byName("bug"), "fix", true, file)]);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).gates, { feature: { specs: true, plan: true }, bug: { fix: true } });
  assert.deepEqual(await readdir(join(dir, "herdr-factory")), ["gates.json"]);
});

test("gates: a lock that stays is refused, however old, and names the file to delete", async (t) => {
  const { file } = await folder(t), past = new Date(Date.now() - 60e3);
  await put(file + ".lock", "");
  await utimes(file + ".lock", past, past);
  await assert.rejects(setGate(byName("bug"), "fix", true, file), /gates\.json is being written by someone else: try again\. .*gates\.json\.lock was left behind: delete it\.$/);
  await assert.rejects(readFile(file), /ENOENT/);
  assert.equal(Math.round((await stat(file + ".lock")).mtimeMs), past.getTime()); // not touched
  await rm(file + ".lock");
  await setGate(byName("bug"), "fix", true, file);
  assert.deepEqual(await gatesFor(byName("bug"), file), ["fix"]);
});

test("gates: the CLI reads and switches them, in the person's config folder", async (t) => {
  const { dir } = await folder(t), helper = join(import.meta.dirname, "../helper/runs.mjs");
  const cli = (...words) => JSON.parse(execFileSync(process.execPath, [helper, "gates", ...words], { encoding: "utf8", env: { ...process.env, HOME: dir }, stdio: ["ignore", "pipe", "pipe"] }));
  const file = join(dir, ".config/herdr-factory/gates.json");
  assert.deepEqual([cli().file, cli().error], [file, null]);
  assert.equal(cli("set", "bug", "fix", "on").runbooks[0].gates[0].on, true);
  assert.equal(cli("set", "bug", "fix", "off").runbooks[0].gates[0].on, false);
  for (const words of [["set", "bug", "fix", "yes"], ["set", "nope", "fix", "on"], ["set", "bug", "nope", "on"], ["get"]]) assert.throws(() => cli(...words));
  await writeFile(file, "{");
  assert.match(cli().error, /^~\/\.config\/herdr-factory\/gates\.json can't be used: it isn't JSON\./);
});

test("instructions: without a flow and with no gate on, they are what the files say without their gate blocks", async () => {
  const common = await readFile(join(RULES, "common.md"), "utf8");
  for (const r of all) {
    const text = (await readFile(join(FOLDER, r.name + ".md"), "utf8")).replace(/\n*\n<!-- gate [\s\S]*?<!-- \/gate -->/g, "");
    const body = /^---\n[\s\S]*?\n---\n([\s\S]*)$/.exec(text)[1], texts = body.split(/^## .+$/m).slice(1);
    assert.equal(await brief({ ...r, flow: null }, FACTS), fill(`${common}# Runbook: ${r.title}\n\n${body.trim()}\n`));
    assert.deepEqual(stageTexts(r, FACTS), Object.fromEntries(r.stages.map((s, i) => [s, fill(texts[i].trim())])));
  }
});

test("instructions: a gate that is on ends its stage, and the gate rules follow once", async () => {
  for (const [name, gates] of [["feature", ["specs"]], ["feature", ["plan"]], ["feature", ["specs", "plan"]], ["bug", ["fix"]]]) {
    const r = byName(name), text = await brief({ ...r, flow: null }, FACTS, gates), off = stageTexts(r, FACTS), now = stageTexts(r, FACTS, gates);
    const raw = await readFile(join(FOLDER, name + ".md"), "utf8");
    assert.equal(text.split("# Approval gates").length, 2);
    assert.ok(!text.includes("{{") && !text.includes("<!--") && text.includes("This run stops for the person's approval at: <gates>."));
    const expected = { ...off };
    for (const id of gates) {
      const [, block] = new RegExp(`<!-- gate ${id}: .* -->\\n([\\s\\S]*?)\\n<!-- /gate -->`).exec(raw), { stage } = r.gates.find((g) => g.id === id);
      expected[stage] = off[stage] + "\n\n" + fill(block);
      assert.ok(text.includes(expected[stage] + "\n\n"), id);
    }
    assert.deepEqual(now, expected);
  }
  assert.match(stageTexts(byName("feature"), FACTS, ["plan"]).design, /Never skip this stage/);
});

test("instructions: with a flow the brief names every stage and has the text of the first only, for every runbook", async () => {
  for (const r of all) {
    const on = r.gates.map((g) => g.id), b = await brief(r, FACTS, on), texts = stageTexts(r, FACTS, on), [first, ...later] = r.stages;
    assert.ok(b.includes(`## ${first}\n\n${texts[first]}\n`), r.name);
    for (const s of r.stages) assert.ok(b.includes(`\n- \`${s}\``), s);
    // Not one line of a later stage or of its gate.
    for (const s of later) for (const line of texts[s].split("\n").filter((l) => l.length > 30)) assert.ok(!b.includes(line), `${r.name} ${s}: ${line}`);
    assert.ok(!b.includes("{{") && !b.includes("<!--") && !/runbook below|stage above/.test(b));
    assert.ok(b.includes("`progress` prints those of the next stages") && b.includes("<dir>/progress instructions"));
  }
  const feature = await brief(byName("feature"), FACTS);
  assert.ok(feature.includes("- `design` (optional), after scope\n") && feature.includes("- `deliver`, after review and verify\n"));
  // With its gate on a stage can't be skipped, so it isn't called optional.
  assert.ok((await brief(byName("feature"), FACTS, ["plan"])).includes("- `design`, after scope\n"));
  assert.ok(/Only an answer that arrives as the message\s+"Answer to question …" is recorded already/.test(feature), "a button that only opens the terminal records nothing");
  assert.ok((await brief(byName("investigate"), FACTS)).includes("This runbook changes nothing in the repository: no edits, no commits.\n\nIts stages"));
});

test("runbooks: all are read from the repository, and none of them speaks of the Factory", async () => {
  // Not from where the skill is installed: that may be nowhere, or another checkout.
  assert.equal(FOLDER, join(import.meta.dirname, "../../../skills/runbooks/"));
  assert.deepEqual(all.map((r) => [r.name, r.error]), [["bug", undefined], ["docs", undefined], ["feature", undefined], ["hunt", undefined], ["investigate", undefined]]);
  for (const r of all) {
    const text = await readFile(join(FOLDER, r.name + ".md"), "utf8");
    assert.doesNotMatch(text, /progress|needs-you|\{\{|run folder|`(finish|skipped|working|done|failed)/i, r.name);
    assert.ok((await brief(r, FACTS)).includes("to ask the person is `finish needs-you`"), r.name);
  }
  const skill = await readFile(join(FOLDER, "SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: runbooks\ndescription: ".*Use when .*Do not use in a Factory run.*"\n---\n/);
  for (const r of all) assert.ok(skill.includes(`\`${r.name}.md\``), r.name);
});

test("instructions: without a flow the brief says nothing of what only a flow has", async () => {
  const b = await brief({ ...byName("feature"), flow: null }, FACTS, ["specs", "plan"]);
  for (const word of ["--result", "/check ", "--exception", "question-answer", "progress instructions", "as evidence", "oracle` first"]) assert.ok(!b.includes(word), word);
  assert.ok(b.includes("## deliver") && b.includes("in the order of the runbook"));
});

test("instructions: a gate block that is mistyped or doesn't end its stage makes the runbook unusable", () => {
  const parse = (body) => parseRunbook(`---\nname: x\nstages: a, b\n---\n${body}`);
  const block = (head = "g: G -> g.md", text = "Stop.") => `<!-- gate ${head} -->\n${text}\n<!-- /gate -->\n`;
  const good = parse(`## a\nfirst\n\n${block()}\n## b\n\n${block("h: H -> h.md")}`);
  assert.deepEqual(good.gates, [{ id: "g", title: "G", stage: "a", file: "g.md" }, { id: "h", title: "H", stage: "b", file: "h.md" }]);
  assert.deepEqual([good.sections, good.body], [{ a: "first", b: "" }, "## a\nfirst\n\n## b"]);
  assert.equal(good.render(["g"]), "## a\nfirst\n\nStop.\n\n## b");
  for (const [body, why] of [
    [`${block()}## a\n## b\n`, /before the first stage/],
    [`## a\n${block()}more\n## b\n`, /must end its stage/],
    [`## a\n${block()}${block("h: H -> h.md")}## b\n`, /must end its stage/],
    [`## a\n${block()}## b\n${block()}`, /same id/],
    [`## a\n${block("g: " + "G".repeat(41) + " -> g.md")}## b\n`, /at most 40/],
    [`## a\n${block("g: G -> report.md")}## b\n`, /can't be its document/],
    [`## a\n${block("g: G -> g.md", " ")}## b\n`, /no text/],
    [`## a\n${block("g: G -> g.md", "<!-- gate")}## b\n`, /its text has/],
    [`## a\n${block("G: G -> g.md")}## b\n`, /not a gate block/],
    [`## a\n${block("g: G -> ../g.md")}## b\n`, /not a gate block/],
    [`## a\n<!-- gate g: G -> g.md -->\nStop.\n## b\n`, /not a gate block/],
    [`## a\nStop.\n<!--/gate-->\n## b\n`, /not a gate block/],
  ]) assert.throws(() => parse(body), why, body);
});
