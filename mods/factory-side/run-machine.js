// Other machines that Herdr is connected to (`hc machine ls`): how this computer names what is on them, and where
// things are there. A machine is its name, or null for this computer. mods/runs/test/copies.test.mjs has the copies.

/** The machine that an id or an address of this computer names (`jarvis/t3`), or null. */
export const machineOf = (id) => (id?.includes("/") ? id.slice(0, id.indexOf("/")) : null);
/** The id as its own machine has it. */
export const bareOf = (id) => (id?.includes("/") ? id.slice(id.indexOf("/") + 1) : id);
/** An id of `machine` as this computer names it. */
export const idOn = (machine, id) => (machine && id ? `${machine}/${id}` : id);

// Prints, after a line of its own (an rc file can print too): node, PATH, the app's folder and the home folder.
const PLACE = 'n=$(command -v node) && command -v hc >/dev/null && printf "\\n@herdr-factory\\n%s\\n%s\\n%s\\n%s\\n" "$n" "$PATH" "${HERDR_APP_HOME:-$HOME/.config/herdr-app}" "$HOME"';

/** Asks another machine where things are: { node, path, app, home }. Its login shell can know what its PATH lacks. `exec`: Herdr's. */
export async function askPlace(exec, machine) {
  let why = "", answered = false;
  for (const [shell, flags] of [["/bin/sh", "-c"], ["/bin/zsh", "-lic"], ["/bin/bash", "-lic"]]) {
    const r = await exec(shell, [flags, PLACE], { on: machine, timeout: 15000 }).catch((e) => { why ||= e.message; return null; });
    const [node, path, app, home] = r?.stdout.split("\n@herdr-factory\n")[1]?.split("\n") ?? [];
    if (r?.code === 0 && node?.startsWith("/")) return { node, path, app, home };
    answered ||= Boolean(r);
  }
  throw Object.assign(new Error(answered ? `node and hc weren't found on ${machine}, on PATH or in its login shell` : why || `Couldn't reach ${machine}`), { missing: answered });
}
