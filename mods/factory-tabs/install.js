// The Factory button and New space… open other mods of this repository. A `git pull` can bring a mod
// that only install.sh links: this notices, says which one, and runs install.sh once the person agreed.

import { appHome, exec, notify, openOverlay, readTextFile, run, setShared, shared } from "herdr";
import { nodePath } from "../../shared/runs/store.ts";

const MODS = { factory: "The Factory screen", issues: "The New space dialog" };
export const MISSING = "herdr-factory.missing"; // the names; factory-side and factory-new-menu read it
const SHOWN = 6; // replaced things named in the question

/** One that can't be read is there: Herdr's own error then says what is wrong with it. */
async function linked(name) {
  try { return (await readTextFile(`${appHome()}/mods/${name}/mod.json`)) !== null; } catch { return true; }
}

/** Finds what isn't linked and tells the other mods. */
export async function note() {
  const missing = [];
  for (const name of Object.keys(MODS)) if (!await linked(name)) missing.push(name);
  if (JSON.stringify(shared(MISSING) ?? []) !== JSON.stringify(missing)) setShared(MISSING, missing);
  return missing;
}

const open = (name) => (name === "factory" ? run("mod.open", { name })
  : openOverlay({ mod: name, kind: "dialog", modal: true, width: 1040, height: 680 }));

/** Opens it, or asks to link it. */
async function openOrAsk(name) {
  if ((await note()).includes(name)) await ask(name); else open(name);
}
export const openFactory = () => openOrAsk("factory");

/** "missing:<mod>": another mod found it missing. "install:<mod>": the person said yes. */
export async function command(words) {
  const [what, name] = words.split(":");
  if (!Object.hasOwn(MODS, name ?? "")) return;
  if (what === "missing") await openOrAsk(name);
  else if (what === "install") await install(name);
}

// This mod's own link leads to the repository: <repo>/dist/mods/factory-tabs, or <repo>/mods/factory-tabs on a machine
// that has only pulled. The shape of its real path says which, and the two files say it is this repository. $3 is the
// folder of Node.js, for a PATH that lacks it.
const SCRIPT = 'cd "$1/mods/factory-tabs" && d="$(pwd -P)" && case "$d" in */dist/mods/factory-tabs) r="${d%/dist/mods/factory-tabs}" ;;'
  + ' *) r="${d%/mods/factory-tabs}" ;; esac && cd "$r" && [ -f install.sh ] && [ -f mods/factory-tabs/mod.json ]'
  + ' && HERDR_APP_HOME="$1" PATH="${3:+$3:}$PATH" exec bash ./install.sh ${2:+"$2"}';
const installer = (...args) => exec("sh", ["-c", SCRIPT, "sh", appHome(), ...args], { timeout: 60000 })
  .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));

const failed = (name, r) => notify({ level: "error", title: `${MODS[name]} isn't installed`,
  body: `Herdr has no mods/${name}. Run ./install.sh in the herdr-factory repository.${r.stderr.trim() ? "\n" + r.stderr.trim().slice(-300) : ""}` });

async function ask(name) {
  const r = await installer("--dry-run");
  if (r.code !== 0) { failed(name, r); return; }
  const lines = r.stdout.split("\n"), rest = (word) => lines.filter((l) => l.startsWith(word + " ")).map((l) => l.slice(word.length).trim());
  const named = [...rest("move").map((x) => `${x} (moved to .pre-herdr-factory)`), ...rest("replace").map((x) => `${x} (a link to somewhere else)`)];
  const list = [...named.slice(0, SHOWN), ...(named.length > SHOWN ? [`and ${named.length - SHOWN} more: ./install.sh --dry-run lists them`] : [])];
  openOverlay({ mod: "confirm", kind: "dialog", width: 480, height: 230 + list.length * 20, props: {
    title: "Run install.sh?",
    detail: `${MODS[name]} (mods/${name}) isn't linked into Herdr yet, usually after an update. install.sh links what is new in the herdr-factory repository.\n\n`
      + (list.length ? `It replaces:\n${list.join("\n")}` : "It replaces nothing."),
    command: { name: `factory-tabs.install:${name}` },
  } });
}

async function install(name) {
  let r;
  try {
    const node = await nodePath(); // the dry run needs none; the build does, and Herdr's PATH may lack it
    r = await installer("", node.slice(0, node.lastIndexOf("/")));
  } catch (e) { r = { code: 1, stdout: "", stderr: e.message }; }
  if (r.code !== 0 || (await note()).includes(name)) { failed(name, r); return; }
  notify({ level: "success", title: "install.sh is done", body: `${MODS[name]} is linked: open it again.` });
}
