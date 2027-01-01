// A world for the bridge tests: an isolated copy of bridge/, a fake agent behind it, and a view client.
//
//   makeWorld({ replace, args, pty, hc, ... })
//     1. makes a new folder: a copy of the bridge's source files (by name: bridge/*.ts and package.json, never
//        node_modules or .packages; with ACP_VIEW_BRIDGE set to a built bridge/, its *.mjs, see built.test.mjs), a node_modules folder of its own with links to the safe packages (ws, diff,
//        beautiful-mermaid, @resvg/resvg-js) and a fake of the adapter's package and of the SDK's (fake-sdk.mjs). With
//        realAdapter, the adapter is a copy of the installed one instead, on the fake SDK;
//     2. replaces what `replace` says (paths in the copy of bridge/: a file to take, or { text });
//     3. checks the copy before anything starts: the adapter, the SDK and acp-agent.ts (when there is one) resolve
//        inside the copy, to the fakes or the replacements, and a link goes only to a safe package;
//     4. starts the copy's bridge.ts as a process, with an explicit environment: a temporary HOME and HERDR_APP_HOME, a
//        small PATH, a CLAUDE_CODE_EXECUTABLE that fails, no HC_*, no credentials, no NODE_OPTIONS;
//     5. gives a view client, the control of the fakes, and ends and removes it all (also what failed).
//
// factory is what the temporary HOME's factory.json holds (an object, or its text); sdkAnswers is in fake-sdk.mjs.
//
// Nothing here starts the real Claude (with realAdapter the adapter runs the stub), hc or Herdr, and nothing here is shipped: the checkout's
// files are only read. bridge.test.mjs puts a fake agent in place of acp-agent.ts (replace: { "acp-agent.ts": ... });
// acp-agent.test.mjs puts a driver in place of bridge.ts; the fake packages are in every copy, to fail closed.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { cp, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, lstat, writeFile, chmod } from "node:fs/promises";
import { realpathSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BRIDGE = join(HERE, "../bridge");
// What a world copies and runs: the sources, or a built bridge/ (built.test.mjs). The packages are always the checkout's.
const RUN = process.env.ACP_VIEW_BRIDGE ?? BRIDGE;
const EXT = existsSync(join(RUN, "bridge.ts")) ? ".ts" : ".mjs";
export const FAKE_ADAPTER = join(HERE, "fake-adapter.js");
const FAKE_SDK = join(HERE, "fake-sdk.mjs");
/** The methods of an agent (agent.ts): both return exactly these. */
export const AGENT_METHODS = ["start", "clear", "prompt", "stop", "permit", "answer", "setMode", "setConfig", "close"];
/** The methods only an agent that needs them has. */
export const OPTIONAL_METHODS = ["ownTurn", "clears", "switching", "workToCome"];
// What the adapter's package needs besides what the bridge has itself.
const OF_ADAPTER = ["@agentclientprotocol/sdk", "zod"];
/** How long any wait takes before it gives up (ms). A bound, never a pause: every wait ends when what it waits for is there. */
export const LIMIT = 20000;
const SAFE = ["ws", "diff", "beautiful-mermaid", "@resvg/resvg-js"];
const ADAPTER = "@agentclientprotocol/claude-agent-acp", SDK = "@anthropic-ai/claude-agent-sdk";

const { WebSocket } = createRequire(join(BRIDGE, "bridge.ts"))("ws");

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

/** The control side of the fake SDK: one connection for each process that loaded it. fake-sdk.mjs says how it is used. */
class SdkSide {
  constructor(answers) {
    this.answers = { ...answers };
    this.calls = []; // every report, in order
    this.queries = []; // the session queries: { q, options, lookup, peer }
    this.peers = new Set();
    this.waiting = new Set();
    this.acks = new Map();
    this.returns = new Map();
    this.n = 0;
    this.whenOpened = new Promise((r) => (this.open = r));
  }
  attach(peer) {
    this.peers.add(peer);
    peer.on("close", () => this.peers.delete(peer));
    peer.write(JSON.stringify({ op: "ready", answers: this.answers }) + "\n");
    return (m) => {
      if (m.ack !== undefined) return this.acks.get(m.ack)?.(m.error);
      if (m.returned !== undefined) return this.returns.get(m.returned)?.(m);
      this.calls.push(m);
      if (m.called === "query") {
        const o = m.options;
        if (!m.lookup) this.queries.push({ q: m.q, options: o, lookup: false, peer });
        else this.open({ cwd: o.cwd, claude: o.pathToClaudeCodeExecutable ?? null, marker: o.env?.HERDR_ACP_VIEW_BRIDGE ?? null,
          persistSession: o.persistSession, strictMcpConfig: o.strictMcpConfig, settingSources: o.settingSources, settings: o.settings, settingsDelivery: o.settingsDelivery });
      }
      for (const check of [...this.waiting]) check();
    };
  }
  /** Settles when get() gives something, asked again at each report. */
  when(get, what) {
    let check;
    return withLimit(new Promise((resolve) => {
      check = () => { const x = get(); if (x !== undefined) { this.waiting.delete(check); resolve(x); } };
      this.waiting.add(check);
      check();
    }), what + " of the fake SDK").finally(() => this.waiting.delete(check));
  }
  /** What the lookup of commands.mjs was opened with, when it is (or a failure at LIMIT). */
  get opened() { return withLimit(this.whenOpened, "call of query() of the fake SDK"); }
  query(nth = 1) { return this.when(() => this.queries[nth - 1], "session query " + nth); }
  called(method, nth = 1) { return this.when(() => this.calls.filter((m) => m.called === method)[nth - 1], "call " + nth + " of " + method); }
  async pushed(nth = 1) { return (await this.when(() => this.calls.filter((m) => m.called === "push" && !m.lookup)[nth - 1], "message " + nth)).message; }

  async send(peer, c) {
    const n = ++this.n;
    const done = new Promise((r) => this.acks.set(n, r));
    peer.write(JSON.stringify({ ...c, n }) + "\n");
    const refused = await withLimit(done, "answer of the fake SDK to " + c.op);
    if (refused) throw new Error("the fake SDK refused " + c.op + ": " + refused);
    return n;
  }
  /** An op for a session query (the latest one, without one given). */
  async on(query, c) {
    const to = query ?? (await this.when(() => this.queries.at(-1), "session query"));
    return this.send(to.peer, { ...c, q: to.q });
  }
  frameOn(query, ...messages) { return this.on(query, { op: "frames", messages }); }
  frame(...messages) { return this.frameOn(undefined, ...messages); }
  end(query) { return this.on(query, { op: "end" }); }
  crash(message, query) { return this.on(query, { op: "throw", message }); }
  async callback(c, query) {
    const to = query ?? (await this.when(() => this.queries.at(-1), "session query"));
    const n = this.n + 1; // the number send() gives it
    const returned = new Promise((resolve, reject) => this.returns.set(n, (m) => (m.error === undefined ? resolve(m.value) : reject(new Error(m.error)))));
    returned.catch(() => {});
    await this.on(to, c);
    return { n, get returned() { return withLimit(returned, "result of " + c.op); } };
  }
  canUseTool(name, input, options = {}, query) { return this.callback({ op: "canUseTool", name, input, options }, query); }
  /** canUseTool with `messages` queued but not read yet: Claude Code asks on a channel of its own. */
  canUseToolAhead(messages, name, input, options = {}, query) { return this.callback({ op: "canUseTool", messages, name, input, options }, query); }
  hook(event, input, toolUseID, query) { return this.callback({ op: "hook", event, input, toolUseID }, query); }
  elicit(request, query) { return this.callback({ op: "elicit", request }, query); }
  dialog(dialog, query) { return this.callback({ op: "dialog", dialog }, query); }
  async abort(of) {
    for (const peer of this.peers) {
      try { return await this.send(peer, { op: "abort", of }); } catch (e) { if (peer === [...this.peers].at(-1)) throw e; }
    }
  }
  async set(method, answer) {
    this.answers[method] = answer; // for a process that loads the fake later
    for (const peer of this.peers) await this.send(peer, { op: "answer", method, answer });
  }
  answer(method, value) { return this.set(method, { value }); }
  fail(method, message) { return this.set(method, { error: message }); }
  hold(method) { return this.set(method, { hold: true }); }
  /** The answer of supportedCommands(), once commands.mjs has asked. */
  async release(commands) { await this.opened; await this.answer("supportedCommands", commands); }
}

/** A view: what link.ts is to the bridge. */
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

/** { text } for makeWorld's replace: bridge/<name> with `from` (a string or a RegExp), which it must have exactly once, replaced by `to`. */
export async function patched(name, from, to) {
  const source = await readFile(join(BRIDGE, name), "utf8");
  const found = typeof from === "string" ? source.split(from).length - 1
    : [...source.matchAll(new RegExp(from, from.flags.includes("g") ? from.flags : from.flags + "g"))].length;
  assert.equal(found, 1, name + " has " + from + " " + found + " times");
  return { text: source.replace(from, typeof to === "function" ? to : () => to) };
}

/** What the checkout's own bridge/ has to be, to be copied. */
async function realModules() {
  const dir = join(BRIDGE, "node_modules");
  if (!existsSync(dir)) throw new Error("the bridge's packages are missing: run sh mods/acp-view/bridge/packages.sh");
  return realpath(dir);
}

export async function makeWorld({ replace = {}, args = [], env = {}, pty = false, hc = false, children = false, noInfo = false, defaultArgs = true, realAdapter = false, factory, sdkAnswers = {} } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "acp-world-")));
  const w = { root, bridgeDir: join(root, "bridge"), cwd: join(root, "work"), appHome: join(root, "app-home"), home: join(root, "home"), info: join(root, "bridge.json"), log: join(root, "bridge.log"),
    views: [], strays: [], peers: new Set(), adapter: new AdapterSide(), sdk: new SdkSide(sdkAnswers), stdout: "", stderr: "", tty: "", ttyHandlers: [], kids: [] };
  try {
    for (const d of [w.bridgeDir, w.cwd, w.appHome, w.home, join(root, "bin"), join(root, "tmp")]) await mkdir(d, { recursive: true });

    // 1. The source files, by name.
    for (const name of (await readdir(RUN, { withFileTypes: true })).filter((e) => e.isFile() && (e.name.endsWith(EXT) || e.name === "package.json")).map((e) => e.name)) {
      await writeFile(join(w.bridgeDir, name), await readFile(join(RUN, name)));
    }
    // 2. Its node_modules: links to the safe packages, and the two fakes (or the adapter itself).
    const modules = await realModules(), mine = join(w.bridgeDir, "node_modules");
    const linked = realAdapter ? [...SAFE, ...OF_ADAPTER] : SAFE;
    for (const pkg of linked) {
      await mkdir(dirname(join(mine, pkg)), { recursive: true });
      await symlink(join(modules, pkg), join(mine, pkg));
    }
    const fake = async (pkg, files) => { for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(mine, pkg, path)), { recursive: true }); await writeFile(join(mine, pkg, path), text); } };
    // Copied, not linked: from a link it would import the real SDK beside the installed adapter.
    if (realAdapter) await cp(join(modules, ADAPTER), join(mine, ADAPTER), { recursive: true });
    else await fake(ADAPTER, { "package.json": '{"name":"' + ADAPTER + '","version":"0.0.0-fake","type":"commonjs"}', "dist/index.js": await readFile(FAKE_ADAPTER, "utf8") });
    await fake(SDK, { "package.json": '{"name":"' + SDK + '","version":"0.0.0-fake","type":"module","main":"index.js"}', "index.js": await readFile(FAKE_SDK, "utf8") });
    if (factory !== undefined) {
      await mkdir(join(w.home, ".config/herdr-factory"), { recursive: true });
      await writeFile(join(w.home, ".config/herdr-factory/factory.json"), typeof factory === "string" ? factory : JSON.stringify(factory));
    }
    // 3. What the test replaces.
    const replaced = {};
    for (const [path, what] of Object.entries(replace)) {
      const text = typeof what === "string" ? await readFile(what) : typeof what.text === "string" ? Buffer.from(what.text) : await readFile(what.from);
      await mkdir(dirname(join(w.bridgeDir, path)), { recursive: true });
      await writeFile(join(w.bridgeDir, path), text);
      replaced[path] = text;
    }
    await check(w, modules, replaced, linked, realAdapter);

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
    const argv = [join(w.bridgeDir, "bridge" + EXT), ...(defaultArgs ? ["--cwd", w.cwd, "--app-home", w.appHome, "--info", w.info, "--log", w.log] : []), ...args];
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
    /** A view, connected like link.ts does. → once the socket is open. */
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
async function check(w, modules, replaced, linked, realAdapter) {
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
  assert.deepEqual(links.map((p) => relative(join(w.bridgeDir, "node_modules"), p)).sort(), [...linked].sort());
  for (const p of links) {
    assert.equal(await readlink(p), join(modules, relative(join(w.bridgeDir, "node_modules"), p)));
    const deps = Object.keys(JSON.parse(await readFile(join(p, "package.json"), "utf8")).dependencies ?? {});
    assert.ok(!deps.includes(ADAPTER) && !deps.includes(SDK), p + " needs the adapter or the SDK");
  }
  // What the copy's bridge.ts resolves.
  const require = createRequire(join(w.bridgeDir, "bridge" + EXT));
  const adapterJson = require.resolve(ADAPTER + "/package.json");
  assert.ok(inside(adapterJson), "the adapter resolves outside the copy: " + adapterJson);
  const index = join(dirname(adapterJson), "dist/index.js");
  if (realAdapter) await same(index, await readFile(join(modules, ADAPTER, "dist/index.js")));
  else assert.match(await readFile(index, "utf8"), /^\/\/ FAKE-CLAUDE-AGENT-ACP/, "not the fake adapter: " + index);
  assert.ok(inside(index));
  // The bridge's files all lie in one folder; the adapter resolves from its own.
  for (const [what, fromHere] of [[SDK, join(w.bridgeDir, "commands" + EXT)], ...(realAdapter ? [[SDK, index]] : [])]) {
    const found = createRequire(fromHere).resolve(what);
    assert.ok(inside(found), "the SDK resolves outside the copy: " + found);
    assert.match(await readFile(found, "utf8"), /^\/\/ FAKE-CLAUDE-AGENT-SDK/, "not the fake SDK: " + found);
  }
  const adapterAgent = "acp-agent" + EXT;
  if (existsSync(join(w.bridgeDir, adapterAgent))) {
    assert.ok(inside(join(w.bridgeDir, adapterAgent)));
    if (replaced[adapterAgent]) await same(join(w.bridgeDir, adapterAgent), replaced[adapterAgent]);
  }
  for (const [path, bytes] of Object.entries(replaced)) { assert.ok(inside(join(w.bridgeDir, path)), path); await same(join(w.bridgeDir, path), bytes); }
  // The safe packages are the real ones, from the packages the lockfile asked for.
  for (const pkg of linked) assert.ok(realpathSync(join(w.bridgeDir, "node_modules", pkg)).startsWith(modules + sep), pkg);
}

/** Ends what runs and removes the folder: the process group of the bridge is killed and waited for, the sockets are closed, each within LIMIT. */
async function stop(w) {
  // On a terminal the bridge has a session of its own under `script` and ignores the hangup, so it is killed by itself.
  try { for (const pid of readFileSync(`/proc/${w.proc.pid}/task/${w.proc.pid}/children`, "utf8").split(" ").filter(Boolean)) process.kill(-pid, "SIGKILL"); } catch {}
  try { if (w.proc && w.proc.pid) process.kill(-w.proc.pid, "SIGKILL"); } catch {}
  for (const ws of [...w.views.map((v) => v.ws), ...w.strays]) try { ws.terminate(); } catch {}
  for (const p of w.peers) p.destroy();
  const bounded = [];
  if (w.exit) bounded.push(withLimit(w.exit, "end of the killed bridge"));
  if (w.server) bounded.push(withLimit(new Promise((r) => w.server.close(r)), "close of the control listener"));
  await Promise.allSettled(bounded);
  if (!process.env.KEEP_WORLD) await rm(w.root, { recursive: true, force: true });
}
