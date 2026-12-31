// Where connections (OAuth and Jira API tokens) are kept: the system keyring through secret-tool
// (GNOME Keyring, KWallet), else a file only this user can read.
// Secrets are piped to secret-tool, never passed as arguments other programs can see.

import { spawn } from "node:child_process";
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const SERVICE = "herdr-factory";
const LOCK_STALE_MS = 60e3; // longer than a token request can take

// A JSON error quotes the text it failed on, here a token.
const unquoted = (e) => (e instanceof SyntaxError ? "it isn't valid JSON" : e.message);

function pipe(cmd, args, input = "") {
  return new Promise((resolve) => {
    // missing: it never ran. absent: there is no such program at all.
    const failed = (e) => ({ missing: true, absent: e.code === "ENOENT", code: -1, stdout: "", stderr: "" });
    let p;
    try { p = spawn(cmd, args); } catch (e) { return resolve(failed(e)); }
    // Not spawn's timeout: its timer outlives a program that isn't there and holds the process open.
    const timer = setTimeout(() => p.kill(), 30000);
    const end = (result) => { clearTimeout(timer); resolve(result); };
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", (e) => end(failed(e)));
    p.on("close", (code) => end({ code: code ?? -1, stdout, stderr: stderr.trim() }));
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}

export function createStore({ dir = join(homedir(), ".local/share/herdr-factory"), secretTool = "secret-tool" } = {}) {
  const file = join(dir, "credentials.json");
  const attrs = (key) => ["service", SERVICE, "connection", key];
  const ready = async () => { await mkdir(dir, { recursive: true, mode: 0o700 }); await chmod(dir, 0o700); };
  const readAll = async () => {
    try { return JSON.parse(await readFile(file, "utf8")); }
    catch (e) { if (e.code === "ENOENT") return {}; throw new Error(`couldn't read ${file}: ${unquoted(e)}`); }
  };
  const writeAll = async (all) => {
    await ready();
    const tmp = file + ".tmp-" + process.pid;
    await writeFile(tmp, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
    await rename(tmp, file);
  };
  const editFile = (change) => store.lock("credentials-file", async () => {
    const all = await readAll();
    if (change(all)) await writeAll(all);
  });

  const store = {
    file,

    async load(key) {
      const saved = (await readAll())[key];
      if (saved) return saved;
      const r = secretTool ? await pipe(secretTool, ["lookup", ...attrs(key)]) : { missing: true };
      if (r.missing) return null;
      if (r.code === 0 && r.stdout) {
        try { return JSON.parse(r.stdout); }
        catch (e) { throw new Error("the login in the system keyring can't be read: " + unquoted(e)); }
      }
      if (r.code === 1 && !r.stderr) return null; // not there
      throw new Error("the system keyring didn't answer" + (r.stderr ? ": " + r.stderr.slice(0, 160) : " (is it locked?)"));
    },

    /**
     * Returns "keyring" or "file": where it went. With startBy, nothing is written after that time, and an
     * error says `started` once something may have been.
     */
    async save(key, value, { startBy } = {}) {
      const write = async (edit) => {
        const r = secretTool ? await pipe(secretTool, ["store", "--label=Herdr factory: " + key, ...attrs(key)], JSON.stringify(value)) : { missing: true };
        if (r.code === 0) {
          await edit((all) => key in all && delete all[key]);
          return "keyring";
        }
        // A rotated refresh token must not be lost, so a failing keyring falls back too.
        await edit((all) => { all[key] = value; return true; });
        return "file";
      };
      if (!startBy) return write(editFile);
      // Take the file's lock before the keyring, so no wait comes after something is written.
      return store.lock("credentials-file", () => {
        if (Date.now() >= startBy) throw Object.assign(new Error("too late to save"), { code: "late" });
        return write(async (change) => { const all = await readAll(); if (change(all)) await writeAll(all); })
          .catch((e) => { throw Object.assign(e, { started: true }); });
      }, Math.max(0, startBy - Date.now()));
    },

    async remove(key) {
      await editFile((all) => key in all && delete all[key]);
      if (!secretTool) return;
      await pipe(secretTool, ["clear", ...attrs(key)]);
      // clear's answer isn't enough to say it is gone: look. Only "not there" counts.
      const r = await pipe(secretTool, ["lookup", ...attrs(key)]);
      // Without any secret-tool there is only the file. One that didn't run or answer proves nothing.
      if (!r.absent && !(r.code === 1 && !r.stderr)) throw Object.assign(new Error("the system keyring couldn't delete this login: unlock it and try again"), { code: "keyring" });
    },

    /** Runs fn while no other process or call holds `name`, waiting for it up to `wait` ms. */
    async lock(name, fn, wait = LOCK_STALE_MS + 10e3) {
      await ready();
      const path = join(dir, name.replace(/[^\w.-]/g, "_") + ".lock");
      const deadline = Date.now() + wait;
      for (;;) {
        try { await (await open(path, "wx", 0o600)).close(); break; }
        catch (e) {
          if (e.code !== "EEXIST") throw e;
          const age = await stat(path).then((s) => Date.now() - s.mtimeMs, () => 0);
          if (age > LOCK_STALE_MS) await rm(path, { force: true }); // its owner died
          else if (Date.now() > deadline) throw Object.assign(new Error("another login or refresh is still running"), { code: "late" });
          else await new Promise((r) => setTimeout(r, 100));
        }
      }
      try { return await fn(); } finally { await rm(path, { force: true }); }
    },
  };
  return store;
}
