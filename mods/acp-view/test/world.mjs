// A world for the bridge tests: an isolated copy of bridge/, a fake agent behind it, and a view client.
//
//   makeWorld({ replace, args, pty, hc, ... })
//     1. makes a new folder: a copy of the bridge's source files (by name: bridge/*.mjs and package.json, never
//        node_modules or .packages), a node_modules folder of its own with links to the safe packages (ws, diff,
//        beautiful-mermaid, @resvg/resvg-js) and a fake of the adapter's package and of the SDK's;
//     2. replaces what `replace` says (paths in the copy of bridge/: a file to take, or { text });
//     3. checks the copy before anything starts: the adapter, the SDK and acp-agent.mjs (when there is one) resolve
//        inside the copy, to the fakes or the replacements, and a link goes only to a safe package;
//     4. starts the copy's bridge.mjs as a process, with an explicit environment: a temporary HOME and HERDR_APP_HOME, a
//        small PATH, a CLAUDE_CODE_EXECUTABLE that fails, no HC_*, no credentials, no NODE_OPTIONS;
//     5. gives a view client, the fake adapter's control, and ends and removes it all (also what failed).
//
// Nothing here starts the real Claude, the real adapter, hc or Herdr, and nothing here is shipped: the checkout's
// files are only read. bridge.test.mjs puts a fake agent in place of acp-agent.mjs (replace: { "acp-agent.mjs": ... });
// acp-agent.test.mjs puts a driver in place of bridge.mjs; the fake packages are in every copy, to fail closed.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, lstat, writeFile, chmod } from "node:fs/promises";
import { realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BRIDGE = join(HERE, "../bridge");
export const FAKE_ADAPTER = join(HERE, "fake-adapter.js");
/** How long any wait takes before it gives up (ms). A bound, never a pause: every wait ends when what it waits for is there. */
export const LIMIT = 20000;
const SAFE = ["ws", "diff", "beautiful-mermaid", "@resvg/resvg-js"];
const ADAPTER = "@agentclientprotocol/claude-agent-acp", SDK = "@anthropic-ai/claude-agent-sdk";

const { WebSocket } = createRequire(join(BRIDGE, "bridge.mjs"))("ws");

/** Waits for ready() to give something; it is asked again at each step, up to LIMIT. For a file that appears, or a process that ends. */
export async function until(ready, what = "something") {
  const end = Date.now() + LIMIT;
  for (;;) {
    const x = await ready();
    if (x) return x;
    if (Date.now() > end) assert.fail("no " + what + " in " + LIMIT + " ms");
    await new Promise((r) => setTimeout(r, 10));
  }
}
/** The promise, or a failure when it is not settled in LIMIT ms. A getter that gives one is only read where it is awaited. */
export const withLimit = (promise, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error("no " + what + " in " + LIMIT + " ms")), LIMIT); timer.unref(); })]).finally(() => clearTimeout(timer));
};
const lines = (peer, onLine) => {
  let buf = "";
  peer.setEncoding("utf8");
  peer.on("data", (d) => { buf += d; let at; while ((at = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, at); buf = buf.slice(at + 1); if (l) onLine(JSON.parse(l)); } });
};

// What the fake SDK of the copy is: `query()` as commands.mjs calls it. supportedCommands() waits for the test.
const FAKE_SDK = String.raw`// FAKE-CLAUDE-AGENT-SDK
import net from "node:net";
export function query({ options }) {
  const control = net.connect(Number(process.env.FAKE_ADAPTER_PORT), "127.0.0.1");
  const opened = { cwd: options.cwd, claude: options.pathToClaudeCodeExecutable ?? null, marker: options.env?.HERDR_ACP_VIEW_BRIDGE ?? null,
    persistSession: options.persistSession, strictMcpConfig: options.strictMcpConfig, settingSources: options.settingSources, settings: options.settings, settingsDelivery: options.settingsDelivery };
  control.on("connect", () => control.write(JSON.stringify({ role: "sdk", opened }) + "\n"));
  control.on("error", () => {});
  let release, fail;
  const commands = new Promise((res, no) => { release = res; fail = no; });
  commands.catch(() => {});
  options.abortController?.signal.addEventListener("abort", () => fail(new Error("aborted")));
  let buf = "";
  control.setEncoding("utf8");
  control.on("data", (d) => { buf += d; let at; while ((at = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, at)); buf = buf.slice(at + 1); if (m.error) fail(new Error(m.error)); else release(m.commands); } });
  return { supportedCommands: () => commands, close: () => control.destroy() };
}
`;

/** The control side of one fake adapter. See fake-adapter.js. */
class AdapterSide {
  constructor() {
    this.received = []; // { raw, msg } for each line the adapter got, in order
    this.signals = [];
    this.waiting = [];
    this.n = 0;
    this.acks = new Map();
    this.whenConnected = new Promise((r) => (this.up = r));
    this.whenExited = new Promise((r) => (this.gone = r));
  }
  /** Settles when the fake adapter has connected, and when it is gone (or fails at LIMIT). */
  get connected() { return withLimit(this.whenConnected, "connection of the fake adapter"); }
  get exited() { return withLimit(this.whenExited, "end of the fake adapter"); }
  attach(peer, first) {
    this.peer = peer;
    this.up();
    peer.on("close", () => this.gone());
    return (m) => {
      if (m.line !== undefined) {
        let msg = null;
        try { msg = JSON.parse(m.line); } catch {}
        this.received.push({ raw: m.line, msg });
        for (const w of [...this.waiting]) w.check();
      } else if (m.signal) this.signals.push(m.signal);
      else if (m.ack !== undefined) this.acks.get(m.ack)?.(m.error);
    };
  }
  async command(c) {
    await this.connected;
    const n = ++this.n;
    const done = new Promise((r) => this.acks.set(n, r));
    this.peer.write(JSON.stringify({ ...c, n }) + "\n");
    const refused = await withLimit(done, "answer of the fake adapter to " + c.op);
    if (refused) throw new Error("the fake adapter refused " + c.op + ": " + refused);
  }
  /** The raw lines the bridge wrote to the adapter, in order, without the test's own syncs. */
  get lines() { return this.received.filter((x) => !String(x.msg?.id).startsWith("sync-")).map((x) => x.raw); }
  /** Waits for the nth line that find() accepts. → its parsed message. */
  line(find, what, nth = 1) {
    return withLimit(new Promise((resolve) => {
      const w = { check: () => { const m = this.received.map((x) => x.msg).filter((x) => x && find(x)); if (m.length >= nth) { this.waiting.splice(this.waiting.indexOf(w), 1); resolve(m[nth - 1]); } } };
      this.waiting.push(w);
      w.check();
    }), "line " + what + " at the adapter\n" + this.lines.join("\n"));
  }
  /** The nth request of that method. */
  request(method, nth = 1) { return this.line((m) => m.method === method && m.id !== undefined, method, nth); }
  notification(method, nth = 1) { return this.line((m) => m.method === method && m.id === undefined, method, nth); }
  /** The bridge's answer to a request of the adapter. */
  reply(id) { return this.line((m) => m.id === id && !m.method, "reply to " + id); }
  /** One write: the objects as lines (strings as they are). */
  write(...items) { return this.command({ op: "write", items }); }
  /** The answer to a request the adapter got, or an error, in a write of its own. */
  respond(req, result = {}) { return this.write(res(req, result)); }
  fail(req, message) { return this.write({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message } }); }
  auto(method, result = {}) { return this.command({ op: "auto", method, result }); }
  /** Returns when the bridge has read all that was written to it before. */
  sync() { return this.command({ op: "sync" }); }
  exit(code) { return this.command({ op: "exit", code }); }
}
/** The response to a request. */
export const res = (req, result = {}) => ({ jsonrpc: "2.0", id: req.id, result });
/** A request, or (without id) a notification, from the adapter to the bridge. */
export const rpc = (method, params, id) => ({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, params });
/** A session/update notification. */
export const update = (sessionId, u) => rpc("session/update", { sessionId, update: u });

/** The control side of the fake SDK. */
class SdkSide {
  constructor() { this.whenOpened = new Promise((r) => (this.open = r)); }
  /** What the SDK was opened with, when it is (or a failure at LIMIT). */
  get opened() { return withLimit(this.whenOpened, "call of query() of the fake SDK"); }
  attach(peer, first) { this.peer = peer; this.open(first.opened); }
  /** The answer of supportedCommands(). */
  async release(commands) { await this.opened; this.peer.write(JSON.stringify({ commands }) + "\n"); }
}

/** A view: what link.js is to the bridge. */
class View {
  constructor(ws, id) {
    this.id = id;
    this.ws = ws;
    this.frames = []; // raw frames, in order
    this.sent = []; // what it sent, as strings
    this.cursor = 0;
    this.waiting = [];
    this.whenClosed = new Promise((r) => ws.on("close", r));
    ws.on("message", (d) => { this.frames.push(String(d)); for (const w of [...this.waiting]) w(); });
  }
  send(msg) { const text = JSON.stringify(msg); this.sent.push(text); this.ws.send(text); }
  sendRaw(text) { this.ws.send(text); }
  /** The next frame (after the last one this returned) that find() accepts. → the parsed frame. */
  next(find, what) {
    const test = typeof find === "string" ? (m) => m.t === find : find;
    return withLimit(new Promise((resolve) => {
      const check = () => {
        for (let i = this.cursor; i < this.frames.length; i++) {
          const m = JSON.parse(this.frames[i]);
          if (test(m)) { this.cursor = i + 1; this.waiting.splice(this.waiting.indexOf(check), 1); return resolve(m); }
        }
      };
      this.waiting.push(check);
      check();
    }), "frame " + (what ?? (typeof find === "string" ? find : find.toString())) + " for view " + this.id + "; got\n" + this.frames.join("\n"));
  }
  /** A frame that find() accepts, anywhere in the frames so far (the cursor stays). → the parsed frame. */
  seen(find, what) {
    const test = typeof find === "string" ? (m) => m.t === find : find;
    return withLimit(new Promise((resolve) => {
      const check = () => {
        for (const raw of this.frames) { const m = JSON.parse(raw); if (test(m)) { this.waiting.splice(this.waiting.indexOf(check), 1); return resolve(m); } }
      };
      this.waiting.push(check);
      check();
    }), "frame " + (what ?? (typeof find === "string" ? find : find.toString())) + " for view " + this.id + "; got\n" + this.frames.join("\n"));
  }
  /** Until n frames are there in all. */
  upTo(n) {
    return withLimit(new Promise((resolve) => {
      const check = () => { if (this.frames.length >= n) { this.waiting.splice(this.waiting.indexOf(check), 1); resolve(); } };
      this.waiting.push(check);
      check();
    }), n + " frames for view " + this.id + "; got\n" + this.frames.join("\n"));
  }
  /** Settles when the socket is closed (or fails at LIMIT). */
  get closed() { return withLimit(this.whenClosed, "close of view " + this.id); }
  close() { this.ws.close(); return this.closed; }
}

const shell = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

/** What the checkout's own bridge/ has to be, to be copied. */
async function realModules() {
  const dir = join(BRIDGE, "node_modules");
  if (!existsSync(dir)) throw new Error("the bridge's packages are missing: run sh mods/acp-view/bridge/packages.sh");
  return realpath(dir);
}

export async function makeWorld({ replace = {}, args = [], env = {}, pty = false, hc = false, children = false, noInfo = false, defaultArgs = true } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "acp-world-")));
  const w = { root, bridgeDir: join(root, "bridge"), cwd: join(root, "work"), appHome: join(root, "app-home"), home: join(root, "home"), info: join(root, "bridge.json"), log: join(root, "bridge.log"),
    views: [], strays: [], peers: new Set(), adapter: new AdapterSide(), sdk: new SdkSide(), stdout: "", stderr: "", tty: "", ttyHandlers: [], kids: [] };
  try {
    for (const d of [w.bridgeDir, w.cwd, w.appHome, w.home, join(root, "bin"), join(root, "tmp")]) await mkdir(d, { recursive: true });

    // 1. The source files, by name.
    for (const name of (await readdir(BRIDGE, { withFileTypes: true })).filter((e) => e.isFile() && (e.name.endsWith(".mjs") || e.name === "package.json")).map((e) => e.name)) {
      await writeFile(join(w.bridgeDir, name), await readFile(join(BRIDGE, name)));
    }
    // 2. Its node_modules: links to the safe packages, and the two fakes.
    const modules = await realModules(), mine = join(w.bridgeDir, "node_modules");
    for (const pkg of SAFE) {
      await mkdir(dirname(join(mine, pkg)), { recursive: true });
      await symlink(join(modules, pkg), join(mine, pkg));
    }
    const fake = async (pkg, files) => { for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(mine, pkg, path)), { recursive: true }); await writeFile(join(mine, pkg, path), text); } };
    await fake(ADAPTER, { "package.json": '{"name":"' + ADAPTER + '","version":"0.0.0-fake","type":"commonjs"}', "dist/index.js": await readFile(FAKE_ADAPTER, "utf8") });
    await fake(SDK, { "package.json": '{"name":"' + SDK + '","version":"0.0.0-fake","type":"module","main":"index.js"}', "index.js": FAKE_SDK });
    // 3. What the test replaces.
    const replaced = {};
    for (const [path, what] of Object.entries(replace)) {
      const text = typeof what === "string" ? await readFile(what) : typeof what.text === "string" ? Buffer.from(what.text) : await readFile(what.from);
      await mkdir(dirname(join(w.bridgeDir, path)), { recursive: true });
      await writeFile(join(w.bridgeDir, path), text);
      replaced[path] = text;
    }
    await check(w, modules, replaced);

    // 4. Stubs, the control connection and the environment.
    const stub = join(root, "claude-stub");
    await writeFile(stub, "#!/bin/sh\necho started >>" + shell(join(root, "claude-was-started")) + "\nexit 1\n");
    await chmod(stub, 0o755);
    w.hcStub = join(root, "hc-ls.json");
    await writeFile(w.hcStub, JSON.stringify({ terminals: children ? [{ parent: "term-1", state: "live" }] : [] }));
    // Only what the shell has itself: the PATH holds nothing else.
    await writeFile(join(root, "bin/hc"), "#!/bin/sh\necho \"$*\" >>" + shell(join(root, "hc-calls")) + "\nwhile IFS= read -r line || [ -n \"$line\" ]; do echo \"$line\"; done <" + shell(w.hcStub) + "\n");
    await chmod(join(root, "bin/hc"), 0o755);
    w.hcCalls = async () => (await readFile(join(root, "hc-calls"), "utf8").catch(() => "")).split("\n").filter(Boolean);
    w.claudeStarted = () => existsSync(join(root, "claude-was-started"));

    const server = createServer((peer) => {
      w.peers.add(peer);
      peer.on("close", () => w.peers.delete(peer));
      peer.on("error", () => {});
      let handle = (first) => { handle = (first.role === "adapter" ? w.adapter : w.sdk).attach(peer, first) ?? (() => {}); };
      lines(peer, (m) => handle(m));
    });
    w.server = server;
    await withLimit(new Promise((r) => server.listen(0, "127.0.0.1", r)), "control listener");

    const environment = { HOME: w.home, HERDR_APP_HOME: w.appHome, XDG_CONFIG_HOME: join(w.home, ".config"), XDG_STATE_HOME: join(w.home, ".state"), TMPDIR: join(root, "tmp"),
      PATH: join(root, "bin"), SHELL: "/bin/sh", LANG: "C.UTF-8", TERM: "xterm", CLAUDE_CODE_EXECUTABLE: stub,
      FAKE_ADAPTER_PORT: String(server.address().port), FAKE_ADAPTER_LOG: join(root, "adapter.log"), ...(hc ? { HC_TERMINAL_ID: "term-1" } : {}), ...env };
    const argv = [join(w.bridgeDir, "bridge.mjs"), ...(defaultArgs ? ["--cwd", w.cwd, "--app-home", w.appHome, "--info", w.info, "--log", w.log] : []), ...args];
    if (pty) {
      // The bridge on a terminal of its own (script makes it); what it writes there is read here, never forwarded.
      const script = ["/usr/bin/script", "/usr/sbin/script", "/bin/script"].find((p) => existsSync(p));
      assert.ok(script, "script (util-linux) is needed for the terminal scenarios");
      w.proc = spawn(script, ["-qfec", [process.execPath, ...argv].map(shell).join(" "), "/dev/null"], { cwd: root, env: environment, stdio: ["pipe", "pipe", "pipe"], detached: true });
      w.proc.stdout.on("data", (d) => { w.tty += d; for (const h of [...w.ttyHandlers]) h(); });
    } else {
      w.proc = spawn(process.execPath, argv, { cwd: root, env: environment, stdio: ["pipe", "pipe", "pipe"], detached: true });
      w.proc.stdout.on("data", (d) => (w.stdout += d));
    }
    w.proc.stderr.on("data", (d) => (w.stderr += d));
    w.exit = new Promise((r) => { w.proc.on("error", (e) => { w.stderr += String(e); r({ code: null, signal: null }); }); w.proc.on("exit", (code, signal) => r({ code, signal })); });
    /** How the bridge ended: { code, signal }; a failure when it does not in LIMIT ms. */
    Object.defineProperty(w, "ended", { get: () => withLimit(w.exit, "end of the bridge") });
    w.running = () => w.proc.exitCode === null && w.proc.signalCode === null;
    if (!noInfo) w.bridgeInfo = await until(() => readFile(w.info, "utf8").then(JSON.parse, () => null), "info file of the bridge");
    return Object.assign(w, helpers(w));
  } catch (e) {
    await stop(w);
    throw e;
  }
}

function helpers(w) {
  return {
    /** A view, connected like link.js does. → once the socket is open. */
    async view(id = "v1") {
      const ws = new WebSocket("ws://127.0.0.1:" + w.bridgeInfo.port + "/?token=" + w.bridgeInfo.token + "&view=" + id);
      const v = new View(ws, id);
      w.views.push(v);
      await withLimit(new Promise((ok, no) => { ws.once("open", ok); ws.once("error", no); }), "connection of view " + id);
      return v;
    },
    /** A connection with a wrong token, as the bridge answers it. */
    refused() {
      const ws = new WebSocket("ws://127.0.0.1:" + w.bridgeInfo.port + "/?token=wrong");
      w.strays.push(ws); // no view: its frames are nobody's; stop() ends it
      ws.on("error", () => {});
      return withLimit(new Promise((ok) => ws.on("close", (code, reason) => ok([code, String(reason)]))), "close of the connection with a wrong token");
    },
    ttyUntil(find, what) {
      return withLimit(new Promise((resolve) => {
        const check = () => { const x = find(w.tty); if (x) { w.ttyHandlers.splice(w.ttyHandlers.indexOf(check), 1); resolve(x); } };
        w.ttyHandlers.push(check);
        check();
      }), what + " on the terminal; got " + JSON.stringify(w.tty));
    },
    /** What a person or hc types in the terminal: a paste and Enter. */
    type: (text) => w.proc.stdin.write("\x1b[200~" + text + "\x1b[201~\r"),
    key: (k) => w.proc.stdin.write(k),
    stop: () => stop(w),
  };
}

/** The copy, before anything runs. Fails closed. */
async function check(w, modules, replaced) {
  const inside = (p) => { const r = realpathSync(p); return r === w.root || r.startsWith(w.root + sep); };
  const same = async (path, bytes) => assert.deepEqual(await readFile(path), bytes, path);
  // Every file of the copy is its own, a regular file inside it.
  for (const entry of await readdir(w.bridgeDir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (relative(join(w.bridgeDir, "node_modules"), path).startsWith("..") === false) continue;
    if (entry.isDirectory()) continue;
    assert.ok((await lstat(path)).isFile() && inside(path), "not a file of its own: " + path);
  }
  // A link goes to a safe package of the real packages, and to nothing else.
  const links = [];
  for (const entry of await readdir(join(w.bridgeDir, "node_modules"), { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if ((await lstat(path)).isSymbolicLink()) links.push(path);
  }
  assert.deepEqual(links.map((p) => relative(join(w.bridgeDir, "node_modules"), p)).sort(), [...SAFE].sort());
  for (const p of links) {
    assert.equal(await readlink(p), join(modules, relative(join(w.bridgeDir, "node_modules"), p)));
    const deps = Object.keys(JSON.parse(await readFile(join(p, "package.json"), "utf8")).dependencies ?? {});
    assert.ok(!deps.includes(ADAPTER) && !deps.includes(SDK), p + " needs the adapter or the SDK");
  }
  // What the copy's bridge.mjs resolves.
  const require = createRequire(join(w.bridgeDir, "bridge.mjs"));
  const adapterJson = require.resolve(ADAPTER + "/package.json");
  assert.ok(inside(adapterJson), "the adapter resolves outside the copy: " + adapterJson);
  const index = join(dirname(adapterJson), "dist/index.js");
  assert.match(await readFile(index, "utf8"), /^\/\/ FAKE-CLAUDE-AGENT-ACP/, "not the fake adapter: " + index);
  assert.ok(inside(index));
  for (const [what, fromHere] of [[SDK, join(w.bridgeDir, "commands.mjs")]]) {
    const found = createRequire(fromHere).resolve(what);
    assert.ok(inside(found), "the SDK resolves outside the copy: " + found);
    assert.match(await readFile(found, "utf8"), /^\/\/ FAKE-CLAUDE-AGENT-SDK/, "not the fake SDK: " + found);
  }
  if (existsSync(join(w.bridgeDir, "acp-agent.mjs"))) {
    assert.ok(inside(join(w.bridgeDir, "acp-agent.mjs")));
    if (replaced["acp-agent.mjs"]) await same(join(w.bridgeDir, "acp-agent.mjs"), replaced["acp-agent.mjs"]);
  }
  for (const [path, bytes] of Object.entries(replaced)) { assert.ok(inside(join(w.bridgeDir, path)), path); await same(join(w.bridgeDir, path), bytes); }
  // The safe packages are the real ones, from the packages the lockfile asked for.
  for (const pkg of SAFE) assert.ok(realpathSync(join(w.bridgeDir, "node_modules", pkg)).startsWith(modules + sep), pkg);
}

/** Ends what runs and removes the folder: the process group of the bridge is killed and waited for, the sockets are closed, each within LIMIT. */
async function stop(w) {
  try { if (w.proc && w.proc.pid) process.kill(-w.proc.pid, "SIGKILL"); } catch {}
  for (const ws of [...w.views.map((v) => v.ws), ...w.strays]) try { ws.terminate(); } catch {}
  for (const p of w.peers) p.destroy();
  const bounded = [];
  if (w.exit) bounded.push(withLimit(w.exit, "end of the killed bridge"));
  if (w.server) bounded.push(withLimit(new Promise((r) => w.server.close(r)), "close of the control listener"));
  await Promise.allSettled(bounded);
  if (!process.env.KEEP_WORLD) await rm(w.root, { recursive: true, force: true });
}
