// bridge/relay.mjs as it runs: a process of its own, with `hc`, `ssh` and `ps` replaced by scripts that stay on this computer.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const { WebSocket, WebSocketServer } = createRequire(new URL("../bridge/relay.mjs", import.meta.url))("ws");
const RELAY = new URL("../bridge/relay.mjs", import.meta.url).pathname;
const PICTURE = "mods/acp-view-assets/0123456789abcdef0123.png", GONE = "mods/acp-view-assets/ffffffffffffffffffff.png";
const until = async (ready) => { for (let i = 0; i < 400; i++) { const x = await ready(); if (x) return x; await new Promise((r) => setTimeout(r, 25)); } assert.fail("nothing came in 10 s"); };

// `ssh … -W host:port target` is a connection, `ssh … target command` runs it; both note the target they were given.
const SSH = `#!${process.execPath}
const net = require("node:net"), fs = require("node:fs"), { spawnSync } = require("node:child_process");
const a = process.argv.slice(2), w = a.indexOf("-W"), dir = process.env.FAKE_DIR;
fs.appendFileSync(dir + "/ssh.log", JSON.stringify(a.filter((x, i) => x !== "-o" && a[i - 1] !== "-o")) + "\\n");
if (fs.existsSync(dir + "/refuse")) { console.error("Warning: something\\nthem@jarvis: Permission denied (publickey)."); process.exit(255); }
if (w >= 0) {
  const [host, port] = a[w + 1].split(":"), s = net.connect(port, host);
  process.stdin.pipe(s); s.pipe(process.stdout); s.on("close", () => process.exit(0)); s.on("error", (e) => { console.error(e.message); process.exit(1); });
} else process.exit(spawnSync("sh", ["-c", a.at(-1)], { stdio: "inherit" }).status);
`;

const dirs = [], running = [];
after(async () => { for (const p of running) p.kill("SIGKILL"); for (const d of dirs) await rm(d, { recursive: true, force: true }); });

/** Two machines in one folder: `here` and `there it's` are their app folders. The bridge there is a server that notes what it gets. */
async function world({ machines = [{ name: "jarvis", target: "them@jarvis:2222", via: false }], refuse = false, idle = 60000, processes = "" } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "acp-relay-")), here = join(dir, "here"), there = join(dir, "there it's");
  dirs.push(dir);
  await mkdir(join(there, "mods/acp-view-assets"), { recursive: true });
  await writeFile(join(there, PICTURE), "a picture");
  await writeFile(join(dir, "ssh"), SSH);
  await writeFile(join(dir, "hc"), `#!/bin/sh\ncat "$FAKE_DIR/machines.json"\n`);
  await writeFile(join(dir, "machines.json"), JSON.stringify({ machines }));
  await writeFile(join(dir, "ps"), `#!/bin/sh\ncat "$FAKE_DIR/processes"\n`);
  await writeFile(join(dir, "processes"), processes);
  for (const f of ["ssh", "hc", "ps"]) await chmod(join(dir, f), 0o755);
  if (refuse) await writeFile(join(dir, "refuse"), "");

  const w = { dir, here, got: [], views: [], sockets: [] };
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((r) => server.once("listening", r));
  server.unref?.(); server._server.unref();
  server.on("connection", (ws, req) => {
    ws._socket.unref();
    w.views.push(req.url); w.sockets.push(ws);
    ws.on("message", (d) => w.got.push(JSON.parse(String(d)))); ws.on("close", () => w.got.push("gone"));
    ws.send(JSON.stringify({ t: "hello", history: [{ t: "asset", path: PICTURE }, { t: "asset", path: GONE }] }));
    ws.send(JSON.stringify({ t: "working", working: 0 }));
  });
  await writeFile(join(there, "bridge.json"), JSON.stringify({ port: server.address().port, token: "far", pid: 1, appHome: there }));

  const info = join(dir, "relay.json");
  w.relay = spawn(process.execPath, [RELAY, "--machine", "jarvis", "--bridge", join(there, "bridge.json"), "--app-home", here, "--info", info, "--log", join(dir, "log"), "--idle-ms", String(idle)],
    { env: { ...process.env, PATH: dir + delimiter + process.env.PATH, FAKE_DIR: dir }, stdio: "inherit" });
  running.push(w.relay);
  w.ended = new Promise((r) => w.relay.on("exit", r));
  w.info = await until(() => readFile(info, "utf8").then(JSON.parse, () => null));
  /** A view, as link.js connects one. */
  w.view = async (token = w.info.token) => {
    const ws = new WebSocket(`ws://127.0.0.1:${w.info.port}/?token=${token}&view=v1`), said = [];
    ws.on("message", (d) => said.push(JSON.parse(String(d))));
    await new Promise((r, no) => { ws.once("open", r); ws.once("error", no); });
    return { ws, said, send: (m) => ws.send(JSON.stringify(m)) };
  };
  w.ssh = async () => (await readFile(join(dir, "ssh.log"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  return w;
}

test("a view talks to the bridge there; the pictures a message names are here before it", async () => {
  const w = await world(), v = await w.view();
  v.ws.once("message", () => { v.first = readFile(join(w.here, PICTURE), "utf8"); });
  await until(() => v.said.length === 2);
  assert.equal(await v.first, "a picture");
  assert.deepEqual(v.said.map((m) => m.t), ["hello", "working"], "in order, also when a picture is missing");
  assert.deepEqual(await readdir(join(w.here, "mods/acp-view-assets")), [PICTURE.split("/").pop()]);
  assert.deepEqual(w.views, ["/?token=far&view=v1"]);
  assert.ok((await w.ssh()).every((a) => a[a.indexOf("-p") + 1] === "2222" && a.includes("them@jarvis")));

  await writeFile(join(w.dir, "shot.png"), "pixels");
  v.send({ t: "prompt", text: "see", images: [join(w.dir, "shot.png"), join(w.dir, "none.png")] });
  v.send({ t: "cancel" });
  await until(() => w.got.length === 2);
  assert.deepEqual(w.got, [{ t: "prompt", text: "see", images: [{ name: "shot.png", data: Buffer.from("pixels").toString("base64") }] }, { t: "cancel" }]);
  assert.match((await until(() => v.said.find((m) => m.t === "notice"))).text, /Could not attach .*none\.png/);
});

test("the last word of a view that closes reaches the bridge, also right after it connected", async () => {
  const w = await world(), v = await w.view();
  v.send({ t: "closing" });
  v.ws.close();
  await until(() => w.got.length === 2);
  assert.deepEqual(w.got, [{ t: "closing" }, "gone"]);
});

test("the view is told when the bridge goes, and can connect again", async () => {
  const w = await world(), v = await w.view();
  await until(() => v.said.length === 2);
  const closed = new Promise((r) => v.ws.once("close", r));
  w.sockets[0].terminate();
  await closed;
  const again = await w.view();
  await until(() => again.said.length === 2);
});

test("only link.js, which can read the info file, gets in", async () => {
  const w = await world();
  await assert.rejects(w.view("guess"), /401/);
  assert.deepEqual(w.views, []);
});

test("why it can't connect is in the info file", async () => {
  const refused = await world({ refuse: true });
  assert.equal(refused.info.error, "Can't connect to Claude on jarvis: them@jarvis: Permission denied (publickey). Run `hc machine login jarvis` in a terminal on this computer.");
  assert.equal(refused.info.refused, true);
  assert.equal(await refused.ended, 1);
  const other = await world({ machines: [{ name: "jarvis", target: "x", via: true }] });
  assert.match(other.info.error, /jarvis isn't an SSH machine/);
  assert.equal(other.info.refused, false);
});

test("a relay that no longer gets to the bridge ends, so it doesn't log in over and over", async () => {
  const w = await world();
  await writeFile(join(w.dir, "refuse"), "");
  await w.view();
  assert.equal(await w.ended, 0);
  await assert.rejects(readFile(join(w.dir, "relay.json")));
});

test("it uses the login that hc's ssh to that machine shares", async () => {
  const ssh = (n, to) => `ssh -S /run/user/1000/herdr-core/ssh-${n} -o ControlMaster=no -o BatchMode=yes -T ${to} sh -c 'exec herdr-core connect'`;
  const w = await world({ processes: ["node x.js", ssh("aaa", "them@other"), ssh("bbb", "them@jarvis"), ssh("ccc", "-p 2222 them@jarvis"), ""].join("\n") }), v = await w.view();
  await until(() => v.said.length === 2);
  const calls = await w.ssh();
  assert.ok(calls.length >= 3 && calls.every((a) => a[a.indexOf("-S") + 1].endsWith("/ssh-ccc") && a[a.indexOf("-p") + 1] === "2222"));
  const none = await world({ processes: ssh("aaa", "them@other") });
  assert.ok((await none.ssh()).every((a) => !a.includes("-S")));
});

test("it ends by itself without a view, and takes its info file along", async () => {
  const w = await world({ idle: 300 }), v = await w.view();
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(w.relay.exitCode, null, "not while a view is connected");
  v.ws.close();
  assert.equal(await w.ended, 0);
  await assert.rejects(readFile(join(w.dir, "relay.json")));
});
