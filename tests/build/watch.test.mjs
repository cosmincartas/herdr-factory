// node --test tests/build/watch.test.mjs   watch.sh in a copy of the checkout, with a throwaway Herdr home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { checkout } from "../checkout.mjs";

const missing = spawnSync("sh", ["-c", "command -v inotifywait && command -v flock"]).status !== 0;

test("watch: a save builds that mod and touches its link and no other; a layout is touched; an error leaves the build", { skip: missing && "needs inotifywait and flock" }, async (t) => {
  const c = await checkout(t), home = join(dirname(c.repo), "herdr home"), at = (path) => join(c.repo, path);
  assert.equal(spawnSync(process.execPath, [at("build.mjs")], { cwd: c.repo, env: c.env }).status, 0);
  await mkdir(join(home, "mods"), { recursive: true });
  await mkdir(join(home, "layouts"));
  for (const name of ["md-preview", "issues"]) await symlink(at("dist/mods/" + name), join(home, "mods", name));
  await symlink(at("layouts/herdr-factory.json"), join(home, "layouts/herdr-factory.json"));

  const out = [], err = [];
  const watcher = spawn("bash", [at("watch.sh")], { env: { ...c.env, HERDR_APP_HOME: home }, detached: true });
  t.after(() => process.kill(-watcher.pid));
  watcher.stdout.on("data", (d) => out.push(...String(d).split("\n").filter(Boolean)));
  watcher.stderr.on("data", (d) => err.push(...String(d).split("\n").filter(Boolean)));
  const lines = (list, pattern) => list.filter((l) => pattern.test(l)).length;
  const until = async (check, what) => { for (const end = Date.now() + 10e3; !check(); await sleep(20)) assert.ok(Date.now() < end, "timed out: " + what + "\n" + out.concat(err).join("\n")); };
  const touched = (name) => lstat(join(home, name), { bigint: true }).then((s) => s.mtimeNs);
  const layout = at("layouts/herdr-factory.json"), reloaded = (what) => lines(out, new RegExp(" reload " + what + "$"));

  // Saving the layout is the proof that the watching has begun.
  const text = await readFile(layout, "utf8");
  while (!reloaded("layouts/herdr-factory.json")) { await writeFile(layout, text); await sleep(100); }
  await sleep(300);
  const before = await touched("layouts/herdr-factory.json"), seen = reloaded("layouts/herdr-factory.json");
  await writeFile(layout, text);
  await until(() => reloaded("layouts/herdr-factory.json") > seen, "layout reload");
  assert.ok(await touched("layouts/herdr-factory.json") > before, "the layout's link is touched");

  const main = at("mods/md-preview/main.js"), built = at("dist/mods/md-preview/main.js"), good = await readFile(main, "utf8");
  const [preview, issues] = [await touched("mods/md-preview"), await touched("mods/issues")];
  await writeFile(main, good + "\nglobalThis.saved = 1;\n");
  await until(() => reloaded("mods/md-preview") === 1, "reload of md-preview");
  assert.match(await readFile(built, "utf8"), /globalThis\.saved = 1/, "dist is updated before the link is touched");
  const reloadedAt = await touched("mods/md-preview");
  assert.ok(reloadedAt > preview, "its link is touched");
  assert.equal(await touched("mods/issues"), issues, "no other link is");

  // A save that changes nothing that runs reloads nothing: the next save, of the other mod, is the first line after it.
  await writeFile(at("mods/md-preview/README.md"), "notes\n");
  await writeFile(at("mods/issues/plain.js"), (await readFile(at("mods/issues/plain.js"), "utf8")) + "\nglobalThis.plain = 1;\n");
  await until(() => reloaded("mods/issues") === 1, "reload of issues");
  assert.equal(reloaded("mods/md-preview"), 1);
  assert.equal(await touched("mods/md-preview"), reloadedAt);

  // An error is printed, the last build and the link stay, and it goes on.
  const was = await readFile(built, "utf8");
  await writeFile(main, good + "\nconst = ;\n");
  await until(() => lines(err, /mods\/md-preview\/main\.js/) && lines(out, /not built/), "the error");
  assert.deepEqual([await readFile(built, "utf8"), await touched("mods/md-preview"), watcher.exitCode], [was, reloadedAt, null]);
  await writeFile(main, good + "\nglobalThis.saved = 2;\n");
  await until(() => reloaded("mods/md-preview") === 2, "the next good save");
  assert.match(await readFile(built, "utf8"), /globalThis\.saved = 2/);
});
