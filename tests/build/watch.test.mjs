// node --test tests/build/watch.test.mjs   watch.sh in a copy of the checkout, with a throwaway Herdr home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { cp, lstat, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { checkout } from "../checkout.mjs";

// How long a step may take before it counts as stuck: a busy CI machine needs seconds for a build, and a save in shared/ makes one per mod.
const STUCK = 60e3;
const missing = spawnSync("sh", ["-c", "command -v inotifywait && command -v flock"]).status !== 0;

test("watch: a save builds that mod and touches its link and no other; a save in shared/ touches the users of that file, direct or through another shared file; a layout is touched; an error leaves the build", { skip: missing && "needs inotifywait and flock" }, async (t) => {
  const c = await checkout(t), home = join(dirname(c.repo), "herdr home"), at = (path) => join(c.repo, path);
  assert.equal(spawnSync(process.execPath, [at("build.mjs")], { cwd: c.repo, env: c.env }).status, 0);
  await mkdir(join(home, "mods"), { recursive: true });
  await mkdir(join(home, "layouts"));
  for (const name of ["md-preview", "issues", "acp-view", "runs"]) await symlink(at("dist/mods/" + name), join(home, "mods", name));
  await symlink(at("layouts/herdr-factory.json"), join(home, "layouts/herdr-factory.json"));

  await mkdir(at("docs")); // a folder of the repository that no part of the build reads
  const out = [], err = [];
  // A throwaway HOME too: nothing the script does with it can reach the person's.
  const watcher = spawn("bash", [at("watch.sh")], { env: { ...c.env, HOME: join(dirname(c.repo), "home"), HERDR_APP_HOME: home }, detached: true });
  t.after(() => { try { process.kill(-watcher.pid); } catch { /* it ended already */ } });
  watcher.stdout.on("data", (d) => out.push(...String(d).split("\n").filter(Boolean)));
  watcher.stderr.on("data", (d) => err.push(...String(d).split("\n").filter(Boolean)));
  const lines = (list, pattern) => list.filter((l) => pattern.test(l)).length;
  const said = () => out.concat(err).join("\n") + "\nwatch.sh exit: " + watcher.exitCode;
  const until = async (check, what) => {
    for (const end = Date.now() + STUCK; !check(); await sleep(20)) {
      assert.equal(watcher.exitCode, null, "watch.sh ended: " + what + "\n" + said());
      assert.ok(Date.now() < end, "timed out: " + what + "\n" + said());
    }
  };
  const touched = (name) => lstat(join(home, name), { bigint: true }).then((s) => s.mtimeNs);
  const layout = at("layouts/herdr-factory.json"), reloaded = (what) => lines(out, new RegExp(" reload " + what + "$"));

  // Saving the layout is the proof that the watching has begun.
  const text = await readFile(layout, "utf8");
  for (const end = Date.now() + STUCK; !reloaded("layouts/herdr-factory.json"); await sleep(100)) {
    assert.equal(watcher.exitCode, null, "watch.sh ended before it watched\n" + said());
    assert.ok(Date.now() < end, "timed out: the watching to begin\n" + said());
    await writeFile(layout, text);
  }
  await sleep(300);
  const before = await touched("layouts/herdr-factory.json"), seen = reloaded("layouts/herdr-factory.json");
  await writeFile(layout, text);
  // Both in one wait: the line of a save from the loop above can still arrive now, before this save touches the link.
  await until(() => reloaded("layouts/herdr-factory.json") > seen && lstatSync(join(home, "layouts/herdr-factory.json"), { bigint: true }).mtimeNs > before, "the layout's link is touched and said to be");

  const main = at("mods/md-preview/main.ts"), built = at("dist/mods/md-preview/main.js"), good = await readFile(main, "utf8");
  const [preview, issues] = [await touched("mods/md-preview"), await touched("mods/issues")];
  await writeFile(main, good + "\nglobalThis.saved = 1;\n");
  await until(() => reloaded("mods/md-preview") === 1, "reload of md-preview");
  assert.match(await readFile(built, "utf8"), /globalThis\.saved = 1/, "dist is updated before the link is touched");
  const reloadedAt = await touched("mods/md-preview");
  assert.ok(reloadedAt > preview, "its link is touched");
  assert.equal(await touched("mods/issues"), issues, "no other link is");

  // A save that changes nothing that runs reloads nothing: the next save, of the other mod, is the first line after it.
  await writeFile(at("mods/md-preview/README.md"), "notes\n");
  await writeFile(at("mods/issues/views/plain.ts"), (await readFile(at("mods/issues/views/plain.ts"), "utf8")) + "\nglobalThis.plain = 1;\n");
  await until(() => reloaded("mods/issues") === 1, "reload of issues");
  assert.equal(reloaded("mods/md-preview"), 1);
  assert.equal(await touched("mods/md-preview"), reloadedAt);

  // An error is printed, the last build and the link stay, and it goes on.
  const was = await readFile(built, "utf8");
  await writeFile(main, good + "\nconst = ;\n");
  await until(() => lines(err, /mods\/md-preview\/main\.ts/) && lines(out, /not built/), "the error");
  assert.deepEqual([await readFile(built, "utf8"), await touched("mods/md-preview"), watcher.exitCode], [was, reloadedAt, null]);
  await writeFile(main, good + "\nglobalThis.saved = 2;\n");
  await until(() => reloaded("mods/md-preview") === 2, "the next good save");
  assert.match(await readFile(built, "utf8"), /globalThis\.saved = 2/);

  // A good save and a broken one in the same burst: the good one still arrives.
  const plain = at("mods/issues/views/plain.ts"), plainWas = await readFile(plain, "utf8"), errors = lines(err, /mods\/issues\/views\/plain\.ts/);
  await Promise.all([writeFile(main, good + "\nglobalThis.saved = 3;\n"), writeFile(plain, plainWas + "\nconst = ;\n")]);
  await until(() => reloaded("mods/md-preview") === 3, "the good save of a burst with a broken one");
  assert.match(await readFile(built, "utf8"), /globalThis\.saved = 3/);
  assert.ok(lines(err, /mods\/issues\/views\/plain\.ts/) > errors, "the broken one is reported");
  assert.equal(reloaded("mods/issues"), 1);

  // Writes outside layouts/, mods/ and shared/ don't hold a save back: one every 50 ms, in the repository and in docs/.
  const noise = setInterval(() => { for (const f of ["noise.txt", "docs/noise.txt"]) writeFileSync(at(f), String(Date.now())); }, 50);
  try {
    await writeFile(main, good + "\nglobalThis.saved = 9;\n");
    await until(() => reloaded("mods/md-preview") === 4, "the build of a save while other files are written");
  } finally { clearInterval(noise); }
  assert.match(await readFile(built, "utf8"), /globalThis\.saved = 9/);

  // A save in shared/ builds every mod by name, and only the users of the file come out changed. issues is still broken
  // from the burst above: it fails alone, and the others arrive. acp-view imports machine.ts; runs imports state.ts, which
  // imports machine.ts; md-preview imports neither.
  const state = at("shared/runs/state.ts"), machine = at("shared/runs/machine.ts");
  const [acp, runs, md] = [await touched("mods/acp-view"), await touched("mods/runs"), await touched("mods/md-preview")];
  await writeFile(state, (await readFile(state, "utf8")) + "\nglobalThis.sharedState = 1;\n");
  await until(() => reloaded("mods/runs") === 1, "reload of runs after a save of shared/runs/state.ts");
  assert.match(await readFile(at("dist/mods/runs/main.js"), "utf8"), /globalThis\.sharedState = 1/);
  assert.ok(await touched("mods/runs") > runs, "the link of a mod that imports the file is touched");
  await sleep(300);
  assert.equal(reloaded("mods/acp-view"), 0, "a mod that doesn't import it is not reloaded");
  assert.equal(await touched("mods/acp-view"), acp);
  await writeFile(machine, (await readFile(machine, "utf8")) + "\nglobalThis.sharedMachine = 1;\n");
  await until(() => reloaded("mods/acp-view") === 1 && reloaded("mods/runs") === 2, "reload of acp-view and of runs after a save of shared/runs/machine.ts");
  assert.match(await readFile(at("dist/mods/acp-view/main.js"), "utf8") + await readFile(at("dist/mods/acp-view/shared/runs/machine.js"), "utf8"), /globalThis\.sharedMachine = 1/);
  assert.match(await readFile(at("dist/mods/runs/main.js"), "utf8"), /globalThis\.sharedMachine = 1/, "through shared/runs/state.ts");
  await sleep(300);
  assert.equal(reloaded("mods/md-preview"), 4, "md-preview is not reloaded again");
  assert.equal(await touched("mods/md-preview"), md);
  assert.equal(reloaded("mods/issues"), 1, "the broken mod stays as it was");

  // A shared save and a mod that goes away in one burst: the mod's built files go as well, and the save arrives.
  const away = join(dirname(c.repo), "away"), gone = at("dist/mods/subagents");
  await mkdir(away);
  assert.ok(await lstat(gone), "subagents is built");
  await Promise.all([writeFile(state, (await readFile(state, "utf8")) + "\nglobalThis.sharedState = 2;\n"), rename(at("mods/subagents"), join(away, "subagents"))]);
  await until(() => !existsSync(gone) && /globalThis\.sharedState = 2/.test(readFileSync(at("dist/mods/runs/main.js"), "utf8")), "the built files of a mod that went in a burst with a shared save, and the save");
  assert.ok(!JSON.parse(await readFile(at("dist/manifest.json"), "utf8")).subagents, "and its entry of the manifest");
  assert.match(await readFile(at("dist/mods/runs/main.js"), "utf8"), /globalThis\.sharedState = 2/, "the shared save arrived");

  // A checkout removes shared/ and makes it again, with its folders: each time it is watched anew, and a save in it is built.
  // (A watch on the old folder, or one that missed a folder made just after its parent, would not see it.)
  const copy = join(away, "shared");
  await cp(at("shared"), copy, { recursive: true });
  for (let i = 1; i <= 5; i++) {
    const watching = lines(out, /^Watching /);
    await rm(at("shared"), { recursive: true });
    await cp(copy, at("shared"), { recursive: true });
    await until(() => lines(out, /^Watching /) > watching, "the watching to start again (" + i + ")");
    await writeFile(state, (await readFile(state, "utf8")) + "\nglobalThis.sharedState = " + (2 + i) + ";\n");
    await until(() => readFileSync(at("dist/mods/runs/main.js"), "utf8").includes("globalThis.sharedState = " + (2 + i) + ";"), "the build of a save in the shared/ made again (" + i + ")");
  }

  // The end leaves no process: not the inotifywait either, which TERM sent to the script alone doesn't reach.
  process.kill(watcher.pid, "SIGTERM");
  for (const end = Date.now() + 10e3; watcher.exitCode === null; await sleep(20)) assert.ok(Date.now() < end, "watch.sh didn't end on TERM\n" + said());
  await sleep(200);
  assert.equal(spawnSync("pgrep", ["-f", "inotifywait.*" + c.repo]).status, 1, "no inotifywait is left");
});
