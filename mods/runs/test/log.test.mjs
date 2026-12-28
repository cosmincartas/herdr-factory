// The event log of a run and its lock.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { append, locked, readEvents } from "../helper/log.mjs";

const made = [];
after(() => Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true }))));
async function folder(log) {
  const dir = await mkdtemp(join(tmpdir(), "factory-log-"));
  made.push(dir);
  if (log !== undefined) await writeFile(join(dir, "events.jsonl"), log);
  return dir;
}
const texts = async (dir, how) => (await readEvents(dir, how)).map((e) => e.text);
const there = (path) => access(path).then(() => true, () => false);
const strict = { strict: true };

test("only strict reading stops at a line that can't be read, and names it", async () => {
  assert.deepEqual(await readEvents(await folder(), strict), []);
  const dir = await folder('{"text":"a"}\n{"text":\n{"text":"b"}\n');
  assert.deepEqual(await texts(dir), ["a", "b"]);
  await assert.rejects(readEvents(dir, strict), /events\.jsonl has a line that can't be read \(line 2\)/);
});

test("an unfinished last line is no event, and the next one isn't lost with it", async () => {
  const dir = await folder('{"text":"a"}\n{"text":"hal');
  assert.deepEqual(await texts(dir, strict), ["a"]);
  await append(dir, { type: "note", text: "b" });
  await append(dir, { type: "note", text: "c" });
  assert.deepEqual(await texts(dir, strict), ["a", "b", "c"]);
  assert.deepEqual(await texts(dir), ["a", "b", "c"]);
});

test("a whole last event without its new line stays one", async () => {
  const dir = await folder('{"text":"a"}');
  assert.deepEqual(await texts(dir, strict), ["a"]);
  await append(dir, { type: "note", text: "b" });
  assert.deepEqual(await texts(dir, strict), ["a", "b"]);
});

test("the lock is there while the work runs and gone after it, also when the work throws", async () => {
  const dir = await folder(), lock = join(dir, "events.lock");
  assert.equal(await locked(dir, () => there(lock), { must: true }), true);
  assert.equal(await there(lock), false);
  await assert.rejects(locked(dir, async () => { throw new Error("no"); }, { must: true }), /^Error: no$/);
  assert.equal(await there(lock), false);
});

test("a lock that stays stops work that must have it, not the rest, and only its maker removes it", async () => {
  const dir = await folder(), lock = join(dir, "events.lock");
  await writeFile(lock, "");
  let ran = 0;
  await assert.rejects(locked(dir, () => ran++, { must: true, wait: 50 }),
    (e) => e.message.includes(lock) && /try again.*stays.*delete/.test(e.message));
  assert.equal(ran, 0);
  await locked(dir, () => ran++, { must: false, wait: 50 });
  assert.equal(ran, 1);
  assert.equal(await there(lock), true);
});

test("separate processes take turns", async () => {
  const dir = await folder(), count = join(dir, "count"), inside = join(dir, "inside");
  await writeFile(count, "");
  const code = `
    import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
    import { locked } from ${JSON.stringify(fileURLToPath(new URL("../helper/log.mjs", import.meta.url)))};
    await locked(${JSON.stringify(dir)}, async () => {
      await writeFile(${JSON.stringify(inside)}, "", { flag: "wx" }); // fails when another is in here
      await new Promise((go) => setTimeout(go, 30));
      await appendFile(${JSON.stringify(count)}, ".");
      await rm(${JSON.stringify(inside)});
    }, { must: true, wait: 30000 });`;
  await Promise.all(Array.from({ length: 6 }, () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code])));
  assert.equal(await readFile(count, "utf8"), "......");
});
