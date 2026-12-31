// node --test mods/acp-view/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// link.js with Herdr's modules replaced: `host.connect` makes the sockets.
// `files`: "machine:path" -> text, with `info` for every other path; `ran`: what ran, as [machine, command, …arguments].
// `sh`: { app, home, env } lets this computer's `sh` run for real, on the folders `app` and `home`.
const INFO = JSON.stringify({ pid: 1, port: 5, token: "t" });
const host = globalThis.linkHost = { connect: null, info: INFO, files: {}, ran: [], away: false, dead: new Set(), terminals: [], spaces: [], hc: null, sh: null,
  async exec(command, args, { on = null } = {}) {
    if (on && host.away) throw new Error(on + " is unreachable");
    host.ran.push([on, command, ...args]);
    if (host.sh && !on && command === "sh") {
      return new Promise((done) => execFile("sh", args, { env: host.sh.env }, (e, stdout, stderr) => done({ code: e ? (e.code ?? 1) : 0, stdout, stderr })));
    }
    const out = (stdout, code = 0) => ({ code, stdout, stderr: "" });
    if (command === "kill" && args[0] === "-0") return out("", host.dead.has(`${on ?? ""}:${args[1]}`) ? 1 : 0);
    if (args[1]?.includes("@herdr-factory")) return out("\n@herdr-factory\n/j/node\n/j/bin\n/j/app\n/home/j\n");
    if (args.some((a) => a.includes("command -v node"))) return out(on ? "/j/node\n" : "/bin/node\n");
    const run = args.indexOf("run");
    if (run >= 0) return out(host.hc(on, args.slice(run + 1)));
    return out("");
  },
  async read(path, { on = null } = {}) {
    if (on && host.away) throw new Error(on + " is unreachable");
    return host.files[`${on ?? ""}:${path}`] ?? host.info;
  } };
const module = (src) => JSON.stringify("data:text/javascript," + encodeURIComponent(src));
const source = (await readFile(new URL("../link.js", import.meta.url), "utf8"))
  .replace('"websocket"', () => module("export const WebSocket = { connect: (url) => linkHost.connect(url) };"))
  .replace('"herdr"', () => module(`export const exec = (...a) => linkHost.exec(...a), hc = (args) => exec("hc", args), appHome = () => linkHost.sh?.app ?? "/app", home = () => linkHost.sh?.home ?? "/home/me",
    readTextFile = (...a) => linkHost.read(...a), spaces = () => linkHost.spaces, terminals = () => linkHost.terminals;`))
  .replace('"../../shared/runs/machine.ts"', JSON.stringify(new URL("../../../shared/runs/machine.ts", import.meta.url).href));
const { Link } = await import("data:text/javascript," + encodeURIComponent(source));

const link = () => {
  const kept = new Map([["bridge-info", "/info"], ["view-id", "v1"]]);
  return new Link({ cwd: "/", store: { get: (k) => kept.get(k) ?? null, set: (k, v) => kept.set(k, v) }, onEvent() {} });
};
const socket = (over = {}) => {
  const log = [];
  return { log, write: async (s) => { log.push(JSON.parse(s).t); }, close: async () => { log.push("close"); }, read: () => new Promise(() => {}), ...over };
};
const cx = { notify() {}, sleep: async () => {} };

test("closing a connected view tells the bridge on its socket", async () => {
  const l = link(), ws = l.ws = socket();
  host.connect = () => assert.fail("no new connection");
  await l.close();
  assert.deepEqual(ws.log, ["closing", "close"]);
});

test("closing between connections opens one to tell the bridge", async () => {
  const ws = socket();
  let url;
  host.connect = async (u) => { url = u; return ws; };
  await link().close();
  assert.equal(url, "ws://127.0.0.1:5/?token=t&view=v1");
  assert.deepEqual(ws.log, ["closing", "close"]);
});

test("a socket that is already dead doesn't keep the bridge from hearing it", async () => {
  const l = link(), ws = socket();
  l.ws = socket({ write: async () => { throw new Error("broken"); } });
  host.connect = async () => ws;
  await l.close();
  assert.deepEqual(ws.log, ["closing", "close"]);
});

test("closing with the bridge gone or unreachable is quiet", async () => {
  host.connect = async () => { throw new Error("refused"); };
  await link().close();
});

test("a connection that completes after the view closed is not left open", async () => {
  const late = socket(), own = socket();
  let done;
  host.connect = () => new Promise((r) => { done = r; });
  const l = link();
  const loop = l.loop(cx);
  await new Promise((r) => setTimeout(r, 5));
  const finish = done;
  host.connect = async () => own;
  await l.close();
  finish(late);
  await loop;
  assert.deepEqual([own.log, late.log, l.ws], [["closing", "close"], ["closing", "close"], null]);
});

// ---------- a pane in a space of jarvis ----------

const THERE = "/home/j/.local/state/herdr-acp-view/";
function far({ kept = {}, ...options } = {}) {
  const store = new Map(Object.entries({ "view-id": "v1", ...kept }));
  Object.assign(host, { info: null, files: {}, ran: [], away: false, dead: new Set(), terminals: [], started: [], urls: [],
    spaces: [{ id: "jarvis/s1", machine: "jarvis", tabs: [{ id: "jarvis/t1" }] }, { id: "s1", machine: null, tabs: [{ id: "t1" }] }] });
  // What starts writes its info file: the bridge there, the relay here.
  host.hc = (on, args) => {
    const info = args[args.indexOf("--info") + 1], bridge = args[args.indexOf("--bridge") + 1];
    host.started.push([on, args]);
    host.files[`${on ?? ""}:${info}`] = JSON.stringify(on ? { pid: 7, port: 70, token: "far" } : { pid: 8, port: 80, token: "near", bridge });
    return JSON.stringify({ address: "t9" });
  };
  const l = new Link({ machine: "jarvis", cwd: "/code/app", pane: "p1", tab: "jarvis/t1", detached: true, store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, onEvent() {}, ...options });
  // The loop goes on until the socket is up; `stop` ends it.
  host.connect = async (url) => { host.urls.push(url); return socket({ read: () => { l.stopped = true; return Promise.resolve(null); } }); };
  return { l, store };
}
const after = (args, name) => args[args.indexOf(name) + 1];

test("in a space of jarvis the bridge starts there, and the pane reaches it through a relay here", async () => {
  const { l, store } = far();
  await l.loop(cx);
  const [[on, bridge], [here, relay], ...more] = host.started;
  assert.deepEqual([on, here, more], ["jarvis", null, []]);
  assert.deepEqual([after(bridge, "--cwd"), after(bridge, "--app-home")], ["/code/app", "/j/app"]);
  assert.deepEqual(bridge.slice(bridge.indexOf("--") + 1, bridge.indexOf("--") + 5), ["env", "PATH=/j/bin", "/j/node", "/j/app/mods/acp-view/bridge/bridge.mjs"]);
  assert.deepEqual(bridge.filter((a) => /^acp-view\.(space|tab|pane)=/.test(a)), ["acp-view.pane=p1", "acp-view.space=s1", "acp-view.tab=t1"], "as jarvis names them");
  assert.ok(after(bridge, "--info").startsWith(THERE));
  assert.deepEqual([after(relay, "--machine"), after(relay, "--bridge")], ["jarvis", after(bridge, "--info")]);
  assert.deepEqual(host.urls, ["ws://127.0.0.1:80/?token=near&view=v1"]);
  assert.equal(store.get("bridge-terminal"), "jarvis/t9");
});

test("a space without a folder: the home folder there", async () => {
  const { l } = far({ cwd: null });
  await l.loop(cx);
  assert.equal(after(host.started[0][1], "--cwd"), "/home/j");
});

test("jarvis can't be reached: the pane waits, and starts no second bridge", async () => {
  const { l } = far({ kept: { "bridge-info": THERE + "b.json" } }), states = [];
  host.files["jarvis:" + THERE + "b.json"] = JSON.stringify({ pid: 7, port: 70, token: "far" });
  host.away = true;
  l.onState = (state) => states.push([state, l.error]);
  let naps = 0;
  await l.loop({ ...cx, sleep: async () => { if (++naps === 6) host.away = false; } });
  assert.deepEqual(states[0], ["error", "jarvis is unreachable"]);
  assert.equal(states.at(-1)[0], "live");
  assert.deepEqual(host.started.map(([on]) => on), [null], "only the relay");
});

test("a bridge of jarvis that ended is replaced, and its session resumed", async () => {
  const { l } = far({ kept: { "bridge-info": THERE + "b.json" }, resumeOf: () => "session-1" });
  host.files["jarvis:" + THERE + "b.json"] = JSON.stringify({ pid: 6, port: 60, token: "old" });
  host.dead.add("jarvis:6");
  await l.loop(cx);
  assert.deepEqual([host.started[0][0], after(host.started[0][1], "--resume")], ["jarvis", "session-1"]);
});

test("a relay that runs is used again, but not for another bridge", async () => {
  const kept = { "bridge-info": THERE + "b.json", "relay-info": "/relay.json" };
  for (const [bridge, starts] of [[THERE + "b.json", 0], [THERE + "old.json", 1]]) {
    const { l } = far({ kept });
    host.files["jarvis:" + THERE + "b.json"] = JSON.stringify({ pid: 7, port: 70, token: "far" });
    host.files[":/relay.json"] = JSON.stringify({ pid: 9, port: 90, token: "kept", bridge });
    await l.loop(cx);
    assert.equal(host.started.length, starts);
    assert.match(host.urls[0], starts ? /:80\// : /:90\//);
  }
});

test("a relay that can't connect says why", async () => {
  const { l } = far({ kept: { "bridge-info": THERE + "b.json" } });
  host.files["jarvis:" + THERE + "b.json"] = JSON.stringify({ pid: 7, port: 70, token: "far" });
  host.hc = (_on, args) => { host.files[":" + after(args, "--info")] = JSON.stringify({ error: "Permission denied" }); return "{}"; };
  await l.loop({ ...cx, sleep: async () => { l.stopped = true; } });
  assert.equal(l.error, "Permission denied");
});

test("a refused login isn't tried again until the person asks", async () => {
  const { l } = far({ kept: { "bridge-info": THERE + "b.json" } });
  host.files["jarvis:" + THERE + "b.json"] = JSON.stringify({ pid: 7, port: 70, token: "far" });
  const works = host.hc;
  let tries = 0, naps = 0;
  host.hc = (_on, args) => { tries++; host.files[":" + after(args, "--info")] = JSON.stringify({ error: "no", refused: true }); return "{}"; };
  await l.loop({ ...cx, sleep: async () => {
    if (++naps < 50) return;
    assert.deepEqual([tries, l.state, l.refused], [1, "error", true]);
    host.hc = works;
    l.retry(cx);
  } });
  assert.deepEqual([tries, l.state, l.refused], [1, "live", false]);
});

test("the same tab in another window joins the bridge that runs for its pane", async () => {
  const terminal = (address, pane) => ({ address, state: "live", labels: { "acp-view": "b", "acp-view.pane": pane } });
  // On jarvis itself the tab and the bridge are this computer's: no relay.
  const { l } = far({ machine: null, tab: "t1" });
  host.files[":/home/me/.local/state/herdr-acp-view/b.json"] = JSON.stringify({ pid: 7, port: 70, token: "own" });
  host.terminals = [terminal("jarvis/t9", "p1"), terminal("t8", "p2"), terminal("t9", "p1")];
  await l.loop(cx);
  assert.deepEqual([host.started, host.urls], [[], ["ws://127.0.0.1:70/?token=own&view=v1"]]);
});

// ---------- the bridge's packages, through bridge/packages.sh and a fake npm ----------

// A copy of the bridge's folder in a temp folder, with a fake `npm` that writes package `dep` at the lockfile's version.
async function bridgeHere({ withScript = true } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "link-packages-")));
  const app = join(root, "app"), bridge = join(app, "mods/acp-view/bridge"), fake = join(root, "fake");
  await mkdir(bridge, { recursive: true });
  await mkdir(fake);
  await writeFile(join(fake, "npm"), String.raw`#!/bin/sh
echo "$*" >>"$FAKE/calls"
if [ "$(cat "$FAKE/mode" 2>/dev/null)" = fail ]; then printf 'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/nope\n' >&2; exit 1; fi
mkdir -p node_modules/dep node_modules/@resvg/resvg-js
printf 'module.exports = {};' >node_modules/@resvg/resvg-js/index.js
sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package-lock.json | head -n 1 >node_modules/dep/version
`, { mode: 0o755 });
  if (withScript) await copyFile(new URL("../bridge/packages.sh", import.meta.url), join(bridge, "packages.sh"));
  await writeFile(join(bridge, "package.json"), "{}");
  const t = {
    root, bridge, fake,
    lock: (v) => writeFile(join(bridge, "package-lock.json"), `{"packages":{"node_modules/dep":{"version": "${v}"}}}\n`),
    mode: (m) => writeFile(join(fake, "mode"), m),
    calls: async () => (await readFile(join(fake, "calls"), "utf8").catch(() => "")).split("\n").filter(Boolean).length,
    version: () => readFile(join(bridge, "node_modules/dep/version"), "utf8").then((s) => s.trim(), () => null),
  };
  await t.lock(1);
  host.sh = { app, home: join(root, "home"), env: { ...process.env, PATH: fake + delimiter + process.env.PATH, FAKE: fake } };
  return t;
}
const leave = async (t) => { host.sh = null; await rm(t.root, { recursive: true, force: true }); };

test("an update of the lockfile is installed before the next bridge starts", async () => {
  const t = await bridgeHere();
  try {
    const seen = [], gaveUp = [];
    for (const v of [1, 2]) {
      await t.lock(v);
      const { l } = far({ machine: null, tab: null });
      const base = host.hc;
      host.hc = (on, args) => { seen.push(readFileSync(join(t.bridge, "node_modules/dep/version"), "utf8").trim()); return base(on, args); }; // what the bridge would load
      let naps = 0;
      await l.loop({ ...cx, sleep: async () => { if (++naps > 20) { gaveUp.push(l.error); l.stopped = true; } } }); // a pane that can't start fails here, it doesn't retry for ever
    }
    assert.deepEqual([gaveUp, seen, await t.calls()], [[], ["1", "2"], 2]);
  } finally { await leave(t); }
});

test("a bridge whose packages can't be installed says why, and starts when they can", async () => {
  const t = await bridgeHere();
  try {
    { // the packages of the first lockfile, and a bridge that went live on them: a regression fails here, it doesn't retry for ever
      const { l } = far({ machine: null, tab: null }), states = [];
      l.onState = (state) => states.push(state);
      let naps = 0;
      await l.loop({ ...cx, sleep: async () => { if (++naps > 20) l.stopped = true; } });
      assert.deepEqual([host.started.length, states.at(-1)], [1, "live"], String(l.error)); // hc was called, and the pane is connected
    }
    await t.lock(2);
    await t.mode("fail");
    const { l } = far({ machine: null, tab: null }), states = [], errors = new Set();
    l.onState = (state) => { states.push(state); errors.add(l.error); };
    let naps = 0, installs = 0, gaveUp = null;
    await l.loop({ ...cx, sleep: async () => {
      errors.add(l.error);
      if (naps > 40) { gaveUp = l.error ?? "no error"; l.stopped = true; return; } // the packages never came
      if (++naps < 6) return;
      installs = await t.calls();
      assert.deepEqual(host.started, [], "nothing started with the old packages");
      await t.mode("ok");
    } });
    assert.equal(gaveUp, null);
    assert.deepEqual([...errors].filter(Boolean).map((e) => /E404 404 Not Found/.test(e) && e.includes("npm.log")), [true]);
    assert.deepEqual(states.filter((s, i) => s !== states[i - 1]), ["starting", "error", "live"], "the reason stays on screen");
    assert.equal(installs, 1 + 6, "one try for each pass, and the limit of four starts doesn't end them");
    assert.equal(await t.version(), "2");
    assert.equal(host.started.length, 1);
  } finally { await leave(t); }
});

test("a computer whose herdr-factory has no packages.sh says to update it", async () => {
  const t = await bridgeHere({ withScript: false });
  try {
    const { l } = far({ machine: null, tab: null });
    await l.loop({ ...cx, sleep: async () => { l.stopped = true; } });
    assert.equal(l.error, "herdr-factory is older than this one: update it");
  } finally { await leave(t); }
});

test("in a space of jarvis the packages are made ready there", async () => {
  const { l } = far();
  await l.loop(cx);
  const [on, command, , shell, , , , state, dir] = host.ran.find((ran) => ran.some((a) => String(a).includes("packages.sh"))) ?? [];
  assert.deepEqual([on, command, shell, state, dir], ["jarvis", "env", "sh", "/home/j/.local/state/herdr-acp-view", "/j/app/mods/acp-view/bridge"]);
});
