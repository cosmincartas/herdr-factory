// Opens a folder of this computer as a space with Claude (ACP). A space can't start with a mod: it
// gets a terminal first, then the tab. Edit it in mods/issues: mods/factory-worktree holds an exact
// copy, because a mod can't import another mod's files.

import { exec, run } from "herdr";

/** The space that `herdr-app do space.new` says it made. Throws its error. */
export function madeSpace({ code, stdout, stderr }) {
  let made = null;
  try { made = JSON.parse(stdout); } catch {}
  if (code === 0 && typeof made?.space === "string") return made.space;
  throw new Error("Couldn't open the space: " + (made?.error || stderr?.trim() || "Herdr didn't say which one it made").slice(0, 300));
}

/** Resolves once the tab was asked for. Keep the calling dialog open until then: closing it ends its tasks. */
export async function openAcpSpace(folder) {
  // run() doesn't tell which space it made; the command line does.
  const space = madeSpace(await exec("herdr-app", ["do", "space.new", JSON.stringify({ folder, machine: "", focus: true })], { timeout: 60000 }));
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  run("tab.new", { name: "Claude (ACP)", space, mod: "acp-view", props: { id, cwd: folder, adoptTab: true } });
}
