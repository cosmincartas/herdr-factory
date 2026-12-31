// A host of fakes.ts that answers the way Herdr does, for a mod that waits for commands and watches folders: exec
// succeeds with no output, shared values are kept, and a test pushes commands and settles watches. It is opt-in:
// scriptedHost() in place of resetHost().
import { spawn } from "node:child_process";
import { calls, resetHost } from "./fakes.ts";

export const TEST_THEME = {
  background: "#101010", foreground: "#e0e0e0", surface: "#181818", canvas: "#0c0c0c",
  chrome: "#141414", popover: "#202020", raised: "#1c1c1c", hover: "#282828", selected: "#303030",
  border: "#383838", input: "#121212", muted: "#909090", dim: "#707070", accent: "#4aa3ff",
  accent_foreground: "#ffffff", solid: "#4aa3ff", solid_foreground: "#101010", selection: "#2a3a4a",
  working: "#4aa3ff", blocked: "#ff5555", done: "#50fa7b", idle: "#909090", unknown: "#707070",
  ansi0: "#1c1c1c", ansi1: "#ff5555", ansi2: "#50fa7b", ansi3: "#f1fa8c", ansi4: "#4aa3ff",
  ansi5: "#bd93f9", ansi6: "#8be9fd", ansi7: "#e0e0e0", ansi8: "#707070", ansi9: "#ff7777",
  ansi10: "#70ff90", ansi11: "#fffca0", ansi12: "#70b8ff", ansi13: "#cba9ff", ansi14: "#a0f0ff",
  ansi15: "#ffffff",
};

const ok = () => ({ code: 0, stdout: "", stderr: "" });

/** exec on this machine's own programs, for host.exec or onExec. */
export function realExec(command: string, args: string[] = [], options: { cwd?: string } = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: process.env });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    // A child killed by a signal closes with a null code; Herdr reports -1, not success.
    child.on("close", (code) => resolve({ code: typeof code === "number" ? code : -1, stdout, stderr }));
  });
}

/** The pending watchFolder calls. */
export const watches: { path: string; resolve: (paths: string[]) => void }[] = [];
const commands: string[] = [], waiting: ((command: string) => void)[] = [];

/** The next nextCommand() answers `command`; it is queued until one is waiting. */
export function pushCommand(command: string) {
  const waiter = waiting.shift();
  if (waiter) waiter(command);
  else commands.push(command);
}

/** Settles the newest watch of `path` with `paths`. → whether there was one. */
export function resolveWatch(path: string, paths: string[]) {
  const entry = watches.filter((w) => w.path === path).pop();
  entry?.resolve(paths);
  return Boolean(entry);
}

function watchFolder(path: string) {
  let resolve!: (paths: string[]) => void;
  const watch = new Promise<string[]>((done) => { resolve = done; });
  watches.push({ path, resolve });
  return Object.assign(watch, { cancel: () => resolve([]) });
}

export function scriptedHost(more?: Record<string, unknown>) {
  // A watch of the test before stays pending: settling it would let that test's view run into this one.
  watches.length = commands.length = waiting.length = 0;
  const values = new Map<string, unknown>();
  resetHost({
    exec: ok, hc: ok, theme: () => TEST_THEME, notify: () => "notify-1", watchFolder,
    openOverlay: () => `overlay-${calls.openOverlay!.length}`,
    shared: (key: string) => values.get(key), setShared: (key: string, value: unknown) => { values.set(key, value); },
    nextCommand: () => new Promise<string>((resolve) => {
      const command = commands.shift();
      if (command !== undefined) resolve(command);
      else waiting.push(resolve);
    }),
    quietSet: true, // Herdr's set_value tells no "change"
    rejects: true, // exec and readTextFile fail with a rejected promise
    ...more,
  });
}
