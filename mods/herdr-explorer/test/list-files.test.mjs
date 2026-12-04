// Find files' file list (search.js listFiles), run for real: no GNU-only tools, so it works on
// macOS too (`head -z` once made it list nothing there).
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reset, useRealExec } from "herdr";
import { listFiles } from "../search.js";

beforeEach(() => { reset(); useRealExec(); });

test("listFiles lists every file, hidden ones too, and leaves .git out", async () => {
  const root = await mkdtemp(join(tmpdir(), "herdr-explorer-list-"));
  await mkdir(join(root, "src", "lib"), { recursive: true });
  await mkdir(join(root, ".git"));
  await writeFile(join(root, ".git", "HEAD"), "ref");
  await writeFile(join(root, "README.md"), "");
  await writeFile(join(root, ".env.example"), "");
  await writeFile(join(root, "src", "main.js"), "");
  await writeFile(join(root, "src", "lib", "with space.js"), "");
  const files = await listFiles(root, null);
  assert.deepEqual(files.sort(), [".env.example", "README.md", "src/lib/with space.js", "src/main.js"]);
});
