// Writing a file on another machine, with a real shell and real files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { host, resetHost } from "../../../shared/testing/fakes.ts";

const { writeText } = await import("../data/files.ts");

test("a write replaces the file it read, also behind a link, and never one that changed or appeared", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "factory-files-")), at = join(dir, "it's a file.json"), link = join(dir, "link.json");
  t.after(() => rmSync(dir, { recursive: true }));
  resetHost();
  host.exec = (command, args, { on }) => new Promise((done) => {
    assert.equal(on, "jarvis");
    execFile(command, args, (e, stdout, stderr) => done({ code: e?.code ?? 0, stdout, stderr }));
  });
  const write = (path, text, expected) => writeText("jarvis", path, text, expected);
  const has = (text) => { assert.equal(readFileSync(at, "utf8"), text); assert.ok(!readdirSync(dir).some((f) => f.includes(".tmp-"))); };

  await write(at, '{ "a": "$HOME `x` %s \\n" }\n', null);
  has('{ "a": "$HOME `x` %s \\n" }\n');
  await assert.rejects(write(at, "b", null), /changed meanwhile/);
  await assert.rejects(write(at, "b", '{ "a": "$HOME `x` %s \\n" }'), /changed meanwhile/, "a newline at the end counts");
  await write(at, "b\n", '{ "a": "$HOME `x` %s \\n" }\n');
  has("b\n");
  symlinkSync(at, link);
  await write(link, "c", "b\n");
  has("c");
  assert.equal(readFileSync(link, "utf8"), "c");
  writeFileSync(at, "");
  await write(at, "d", "");
  has("d");
  await assert.rejects(write(join(dir, "gone.json"), "x", "old"), /changed meanwhile/);
  assert.equal(existsSync(join(dir, "gone.json")), false);
  await assert.rejects(write(join(dir, "no", "folder.json"), "x", null));
});
