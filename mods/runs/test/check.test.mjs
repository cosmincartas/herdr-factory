// node --test mods/runs/test/check.test.mjs   The check script that a start writes. Real git and processes in temp
// folders; no Herdr, hc or agents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listRuns } from "../helper/state.ts";
import { start } from "../helper/lifecycle.ts";
import { ISSUE, flowing, git, world } from "./flowing.mjs";

/** flowing, with the run's check script: → { code, out, err, event: the one it wrote or null }. */
async function checking(t, how) {
  const w = await flowing(t, how), script = join(w.dir, "check");
  const checks = async () => ((await w.log()) ? (await w.events()).filter((e) => e.type === "check") : []);
  const check = async (...args) => {
    const before = (await checks()).length, r = spawnSync(script, args, { encoding: "utf8", maxBuffer: 8 << 20 }), after = await checks();
    return { code: r.status, out: r.stdout, err: r.stderr, event: after.length > before ? after.at(-1) : null };
  };
  return { ...w, script, check, checks, sh: (text) => check("sh", "-c", text) };
}

test("check: records command, exit code, commit and output, and exits as the command did", async (t) => {
  const w = await checking(t), head = git(w.worktree, "rev-parse", "HEAD");
  assert.equal((await stat(w.script)).mode & 0o777, 0o700);
  const got = await w.check("sh", "-c", 'echo "$0 in $(pwd)"; echo oh >&2; exit 3', "a b; $(x)");
  const { command, code, commit, output, bytes, moved, signal, changed } = got.event;
  assert.deepEqual([got.code, code, commit, command.at(-1), moved, signal, changed], [3, 3, head, "a b; $(x)", undefined, undefined, undefined]);
  assert.match(output, /^checks\/check-[0-9a-f]{8}\.log$/);
  const text = await readFile(join(w.dir, output), "utf8");
  assert.deepEqual([text, bytes], [`a b; $(x) in ${w.worktree}\noh\n`, Buffer.byteLength(text)]);
  assert.ok(got.out.startsWith(text) && got.out.endsWith(`(exit 3) at ${head.slice(0, 7)}. Output: ${join(w.dir, output)}\n`) && got.out.includes("check failed: sh -c"), got.out);
  // The state folder that the script names for itself isn't the command's.
  assert.equal((await w.sh('echo "[$HERDR_FACTORY_STATE]"')).out.split("\n")[0], "[]");
});

test("check: only one that passed at the last commit is verify's evidence", async (t) => {
  const w = await checking(t);
  await w.built(); await w.reviewed();
  const tester = await w.result("tester-1"), verify = ["stage", "verify", "done", "ok", "--result", tester];
  await w.refused(/verify needs a passed check at the last commit/, ...verify);
  await w.check("false");
  await w.refused(/"false" failed there \(exit 1, checks\/check-/, ...verify);
  assert.match((await w.check("true")).out, /^check passed: true \(exit 0\)/);
  await w.commit();
  await w.refused(/verify needs a passed check/, ...verify);
  await w.check("true");
  assert.match(w.progress(...verify), /^verify done at/);
  assert.equal((await w.events()).at(-1).evidence.find((x) => x.kind === "check").command.join(), "true");
});

test("check: nothing runs and nothing is written without a command, with uncommitted changes, or without the program", async (t) => {
  const w = await checking(t), ran = join(w.worktree, "ran");
  for (const [args, why] of [[[], /usage: check <command>/], [["no-such-program"], /check can't start "no-such-program"/]]) {
    const got = await w.check(...args);
    assert.deepEqual([got.code, got.event], [125, null]);
    assert.match(got.err, why);
  }
  assert.deepEqual(await readdir(join(w.dir, "checks")), []);
  await writeFile(join(w.worktree, "new.txt"), "x\n"); // untracked counts
  const got = await w.check("touch", "ran");
  assert.deepEqual([got.code, got.event, existsSync(ran)], [125, null, false]);
  assert.equal(got.err, "check doesn't run with uncommitted changes: new.txt. Commit first.\n");
});

test("check: it doesn't count when the commit or a tracked file changed while it ran; build output is fine", async (t) => {
  const w = await checking(t);
  await w.commit(); // f1 is tracked
  const output = await w.sh("echo x > built.o");
  assert.deepEqual([output.code, output.event.moved], [0, undefined]);
  execFileSync("rm", [join(w.worktree, "built.o")]);
  const head = git(w.worktree, "rev-parse", "HEAD");
  const committed = await w.sh("git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m during");
  assert.deepEqual([committed.code, committed.event.moved, committed.event.commit], [0, true, head]);
  assert.match(committed.out, /check doesn't count: .*The commit or a tracked file changed while it ran\./);
  const edited = await w.sh("echo y >> f1");
  assert.deepEqual([edited.code, edited.event.moved], [0, true]);
});

test("check: in a handed-over space it runs with uncommitted files, names them, and sees a further edit", async (t) => {
  const w = await checking(t, { handedOver: true });
  await w.commit();
  await writeFile(join(w.worktree, "f1"), "theirs\n");
  await writeFile(join(w.worktree, "new.txt"), "x\n");
  const got = await w.check("true");
  assert.deepEqual([got.code, got.event.moved, got.event.changed, got.event.files], [0, undefined, 2, ["f1", "new.txt"]]);
  assert.match(got.out, /check passed: .*Uncommitted in this handed-over space: f1, new\.txt\./);
  // The file is listed as changed before and after: only what is in it tells.
  assert.equal((await w.sh("echo more >> f1")).event.moved, true);
});

/** An environment whose git edits the tracked f1 right after the first status. */
async function editingGit(w) {
  const bin = join(w.dir, "bin"), real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  await mkdir(bin);
  await writeFile(join(bin, "git"), `#!/bin/sh\n'${real}' "$@"; code=$?\ncase "$*" in *--untracked-files=all*) [ -e '${bin}/done' ] || { : > '${bin}/done'; echo late >> f1; };; esac\nexit $code\n`);
  await chmod(join(bin, "git"), 0o755);
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
}

test("check: a file that changes between its two looks at the worktree counts as uncommitted", async (t) => {
  for (const handedOver of [false, true]) {
    const w = await checking(t, { handedOver });
    await w.commit();
    const env = await editingGit(w);
    const r = spawnSync(w.script, ["touch", "ran"], { encoding: "utf8", env });
    if (handedOver) assert.match(r.stdout, /Uncommitted in this handed-over space: f1\./);
    else {
      assert.deepEqual([r.status, existsSync(join(w.worktree, "ran"))], [125, false]);
      assert.match(r.stderr, /uncommitted changes: f1\. Commit first/);
    }
  }
});

test("check: a pipe in place of a tracked file doesn't stop it", async (t) => {
  for (const handedOver of [false, true]) {
    const w = await checking(t, { handedOver });
    await w.commit();
    execFileSync("sh", ["-c", "rm f1 && mkfifo f1"], { cwd: w.worktree });
    const r = spawnSync(w.script, ["true"], { encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL" });
    assert.equal(r.status, handedOver ? 0 : 125, r.signal ?? r.stderr);
  }
});

test("check: the files are all in the log, twenty in the reply and none in the list of runs", async (t) => {
  const w = await checking(t, { handedOver: true });
  for (let n = 10; n < 35; n++) await writeFile(join(w.worktree, `new${n}`), "x\n");
  const got = await w.check("true");
  assert.deepEqual([got.event.changed, got.event.files.length], [25, 25]);
  assert.match(got.out, /handed-over space: new10, .*new29 and 5 more\./);
  const [listed] = await listRuns(w.at), event = listed.events.find((e) => e.type === "check");
  assert.deepEqual([event.changed, event.files], [25, undefined]);
});

test("check: what the second look adds to more than 200 files is counted", async (t) => {
  const w = await checking(t, { handedOver: true });
  await w.commit();
  for (let n = 100; n < 301; n++) await writeFile(join(w.worktree, `new${n}`), "x\n");
  const r = spawnSync(w.script, ["true"], { encoding: "utf8", env: await editingGit(w) });
  assert.match(r.stdout, / and 182 more\./);
  const event = (await w.checks()).at(-1);
  assert.deepEqual([event.changed, event.files.length], [202, 200]);
});

test("check: what ignores the signal with its output closed is killed before the check ends", async (t) => {
  const w = await checking(t);
  const child = spawn(w.script, ["sh", "-c", `sh -c 'trap "" TERM; echo $$; exec sleep 30 >/dev/null 2>&1' & wait`]);
  const ended = new Promise((resolve) => child.on("exit", resolve));
  let pid = 0;
  while (!pid) {
    await new Promise((go) => setTimeout(go, 20));
    for (const file of await readdir(join(w.dir, "checks")).catch(() => [])) pid ||= Number((await readFile(join(w.dir, "checks", file), "utf8")).trim());
  }
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch {} });
  child.kill("SIGTERM");
  assert.equal(await ended, 143);
  // A killed one can be listed for a moment, until it is reaped.
  const alive = () => readFile(`/proc/${pid}/stat`, "utf8").then((s) => !/\) [ZX] /.test(s), () => false);
  for (let n = 0; n < 50 && await alive(); n++) await new Promise((go) => setTimeout(go, 20));
  assert.equal(await alive(), false);
});

test("check: a signal reaches the command and is recorded; a check that is killed records nothing", async (t) => {
  const w = await checking(t);
  // Nothing is shown before the command ends, so wait for its output file instead.
  const running = async (signal) => {
    const before = (await readdir(join(w.dir, "checks")).catch(() => [])).length;
    const child = spawn(w.script, ["sh", "-c", "echo $$; exec sleep 30"]), ended = new Promise((resolve) => child.on("exit", (code, by) => resolve([code, by])));
    let pid = 0;
    while (!pid) {
      await new Promise((go) => setTimeout(go, 20));
      const files = await readdir(join(w.dir, "checks")).catch(() => []);
      if (files.length > before) for (const file of files) pid ||= Number((await readFile(join(w.dir, "checks", file), "utf8")).trim());
    }
    child.kill(signal);
    return { ended: await ended, pid };
  };
  const { ended } = await running("SIGTERM"), [event] = await w.checks();
  assert.deepEqual([ended, event.signal, event.code], [[143, null], "SIGTERM", null]);
  execFileSync("rm", ["-r", join(w.dir, "checks")]);
  const killed = await running("SIGKILL");
  assert.deepEqual([killed.ended, (await w.checks()).length], [[null, "SIGKILL"], 1]);
  process.kill(killed.pid); // what a killed check leaves behind
});

test("check: a long output keeps its start and its end; the terminal gets the end", async (t) => {
  const w = await checking(t);
  const got = await w.check(process.execPath, "-e", 'process.stdout.write("A" + "x".repeat(3 << 20) + "Z")');
  const text = await readFile(join(w.dir, got.event.output), "utf8"), left = (3 << 20) + 2 - (1 << 20) - (64 << 10);
  assert.deepEqual([got.event.bytes, got.event.cut, text[0], text.at(-1)], [(3 << 20) + 2, true, "A", "Z"]);
  assert.ok(text.includes(`\n… ${left} bytes left out …\n`));
  assert.ok(got.out.length < 1000 && got.out.includes("xZ\ncheck passed:"), "of one that passed only the summary");
  const failed = await w.check(process.execPath, "-e", 'process.stdout.write("x".repeat(1 << 20) + "Z"); process.exitCode = 1');
  assert.ok(failed.out.length > 4000 && failed.out.length < 5000 && failed.out.includes("xZ\ncheck failed:"));
});

test("progress can't run a check, and the orchestrator is allowed nothing but progress", async (t) => {
  const w = await world(t), opened = [];
  const { id } = await start({ key: ISSUE.key, runbook: "feature", root: w.repo }, { ...w.deps, open: async (run, argv) => { opened.push(argv); return { terminal: "t1", space: "sp1" }; } });
  const dir = join(w.at.runs, id), argv = opened[0], ran = join(w.dir, "ran");
  assert.deepEqual(argv.slice(argv.indexOf("--allowedTools")), ["--allowedTools", `Bash(${join(dir, "progress")}:*)`]);
  assert.throws(() => execFileSync(join(dir, "progress"), ["check", "touch", ran], { stdio: "pipe" }), /usage: progress/);
  const helper = join(import.meta.dirname, "../helper/runs.ts");
  assert.throws(() => execFileSync(process.execPath, [helper, "check", id, "touch", ran], { env: { ...process.env, HERDR_FACTORY_STATE: w.at.state }, stdio: "pipe" }), /usage: runs\.mjs/);
  assert.equal(existsSync(ran), false);
  assert.doesNotMatch(await readFile(helper, "utf8"), /from "\.\/check\.mjs"|import\([^)]*check\.mjs/);
});
