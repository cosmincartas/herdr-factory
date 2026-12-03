// Agent Observatory: registers each Pi session (see obs_register.py).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(homedir(), ".config/herdr-app/mods/agent-observatory/hooks/obs_register.py");

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    if (!id) return;
    await pi.exec("python3", [SCRIPT, "pi", id, event.reason ?? ""], { timeout: 10000 }).catch(() => {});
  });
}
