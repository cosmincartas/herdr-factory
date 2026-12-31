// A throwaway copy of this checkout, for tests that run install.sh, watch.sh or the build: they write dist/ and links, and
// the checkout's own dist/ is what a linked Herdr loads. node_modules is a link to the checkout's, so there is no install.
// npm is a fake first on PATH, never the network: it logs its arguments, then links node_modules (or fails: NPM_FAIL=1;
// like the real one it leaves dev dependencies out under NODE_ENV=production, unless it is given --include=dev).
// bin/ has a link to node as well: a test that has to find Node through a folder gets one with no real npm in it.
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const source = await realpath(join(import.meta.dirname, ".."));
const COPIED = ["mods", "shared", "layouts", "themes", "skills", "install.sh", "watch.sh", "build.mjs", "package.json", "package-lock.json"];
const NPM = '#!/bin/sh\necho "$*" >> "$NPM_LOG"\n[ -z "$NPM_FAIL" ] || { echo "npm error: no network" >&2; exit 1; }\n'
  + 'case " $* " in *" --include=dev "*) ;; *) [ "$NODE_ENV" != production ] || exit 0 ;; esac\n'
  + 'rm -rf node_modules\nln -s "$NPM_MODULES" node_modules\n';

/**
 * → { repo, bin, env, npm }: the copy (its path has a space, as a person's can), the folder of the fake npm, the
 * environment to run in (a test adds its own HOME), and the arguments each call of npm had.
 * packages: false leaves out node_modules, which only the fake npm brings.
 */
export async function checkout(t, { packages = true } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "checkout-"))), repo = join(root, "the repo"), bin = join(root, "bin");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(bin);
  await writeFile(join(bin, "npm"), NPM, { mode: 0o755 });
  await symlink(process.execPath, join(bin, "node"));
  await cp(source, repo, { recursive: true, filter: (from) => {
    const rel = from.slice(source.length + 1); // "" for the checkout itself
    return !rel || (COPIED.includes(rel.split("/")[0]) && !/(^|\/)(node_modules|\.packages|gpui-kit\.d\.ts)$/.test(rel));
  } });
  if (packages) await symlink(join(source, "node_modules"), join(repo, "node_modules"));
  const log = join(root, "npm.log"), env = { ...process.env, PATH: bin + ":" + process.env.PATH, NPM_LOG: log, NPM_MODULES: join(source, "node_modules") };
  delete env.NPM_FAIL;
  return { repo, bin, env, npm: () => { try { return readFileSync(log, "utf8").trim().split("\n").filter(Boolean); } catch { return []; } } };
}
