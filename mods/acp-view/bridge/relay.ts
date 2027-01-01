#!/usr/bin/env node
// acp-view relay: this computer's end of a bridge on another machine.
//
//   acp-view mod  <--loopback WebSocket-->  relay  <--the same, inside SSH-->  bridge, on the machine
//
// The bridge listens on its machine's loopback only, and Herdr's mods have no sockets of their own but a
// WebSocket. So link.ts starts this and connects to it as it would to a bridge. Every connection of a view is one
// to the bridge, through an `ssh -W` of its own that ends with it.
//
// Two things in the messages are files, and each side has its own: pictures from the bridge are fetched
// into this computer's app folder before the message that names them goes on, and images attached here are sent along.
//
// SSH must connect without a question: through the login that hc shares (`hc machine login`), or with a key or an
// agent, and a known host key. The relay ends when no view has been connected for a while.
//
// Usage: node relay.mjs --machine NAME --bridge INFO_FILE_THERE --app-home DIR --info FILE [--log FILE] [--idle-ms N]

import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { BridgeInfo, FromView, Notice, Prompt, RelayInfo } from "../../../shared/acp/contract.ts";

/** What a view sends to the relay: the images of a prompt are paths on this computer. */
type FromPane = Exclude<FromView, Prompt> | (Omit<Prompt, "images"> & { images: string[] });
/** One of `hc machine ls --json`, by what is read here. */
type Machine = { name: string; via: unknown; target?: unknown };

const args = Object.fromEntries(process.argv.slice(2).reduce<[string, string][]>((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const { machine: MACHINE, bridge: BRIDGE, info: INFO, "app-home": APP_HOME } = args;
const IDLE_MS = Number(args["idle-ms"] ?? 60 * 1000);
if (!MACHINE || !BRIDGE || !INFO || !APP_HOME) {
  console.error("usage: relay.mjs --machine NAME --bridge INFO_FILE_THERE --app-home DIR --info FILE");
  process.exit(2);
}
const FRAME = 32 * 1024 * 1024; // the bridge's limit
const ATTACH = 20 * 1024 * 1024; // the images of a message, which grow by a third in it
const PICTURE = 25 * 1024 * 1024;
// The names that assets.ts gives. The other machine says them, so nothing else is ever written here.
const PICTURES = /mods\/acp-view-assets\/[0-9a-f]{20}\.(?:png|jpg|gif|webp|bmp)/g;
const SSH = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"];

const logStream = args.log ? createWriteStream(args.log, { flags: "a" }) : process.stderr;
const log = (...a: unknown[]) => logStream.write(`${new Date().toISOString()} ${a.map((x) => (x instanceof Error ? x.message : String(x))).join(" ")}\n`);
const lastLine = (text: string) => text.trim().split("\n").pop()!.trim();

/** Runs a program → its output, as bytes. */
const output = (command: string, argv: string[], maxBuffer = 1 << 20) => new Promise<Buffer>((done, fail) => {
  execFile(command, argv, { encoding: "buffer", maxBuffer, timeout: 30000 }, (e, stdout, stderr) => (e ? fail(new Error(lastLine(String(stderr)) || e.message)) : done(stdout)));
});

/** ssh's arguments for the machine: `user@host`, or `user@host:port` as `hc machine add` takes it. */
async function sshTarget() {
  const { machines = [] }: { machines?: Machine[] } = JSON.parse(String(await output("hc", ["machine", "ls", "--json"])));
  const target = machines.find((m) => m.name === MACHINE && m.via === false)?.target;
  if (typeof target !== "string" || !target || target.startsWith("-")) throw new Error(`${MACHINE} isn't an SSH machine, so Claude (ACP) can't be shown from there`);
  const [, host, port] = /^([^:]+):(\d+)$/.exec(target) ?? [null, target] as [string | null, string, string?];
  return [...await sharedLogin(host, port), ...(port ? ["-p", port] : []), host];
}

/** `-S SOCKET` as hc's own ssh to the machine has it, so a password typed for hc counts here too. ssh connects by
 * itself when nobody listens there. hc doesn't tell the path, so it's read from its process. */
async function sharedLogin(host: string, port: string | undefined) {
  const processes = await output("ps", ["-ww", "-U", String(process.getuid!()), "-o", "args="], 1 << 24).then(String, () => "");
  for (const words of processes.split("\n").map((l) => l.trim().split(/\s+/))) {
    const socket = words[words.indexOf("-S") + 1], at = words.indexOf(host);
    if (basename(words[0]) !== "ssh" || !/\/herdr-core\/ssh-[^/]+$/.test(socket) || at < 0) continue;
    if (port && !words.slice(0, at).some((w, i, all) => w === `-p${port}` || (w === "-p" && all[i + 1] === port))) continue;
    return ["-S", socket, "-o", "ControlMaster=no"];
  }
  return [];
}

/** Whether only a person can help: a login that ssh would have to ask for. */
const isRefusal = (text: string) => /permission denied|host key verification failed|too many authentication failures/i.test(text);

const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;
const fileThere = (path: string, max?: number) => output("ssh", [...SSH, ...target, `cat ${quoted(path)}`], max);

/** A connection to a port of the machine's loopback. */
function tunnel(port: number) {
  const ssh = spawn("ssh", [...SSH, "-W", `127.0.0.1:${port}`, ...target], { stdio: ["pipe", "pipe", "pipe"] });
  const stream = Duplex.from({ readable: ssh.stdout, writable: ssh.stdin });
  let said = "";
  ssh.stderr.on("data", (d) => { said = (said + d).slice(-2000); });
  ssh.on("error", (e) => stream.destroy(e));
  // Once all it wrote has been read. Without this, the stream would wait for its other half.
  ssh.on("close", (code) => stream.destroy(code ? new Error(lastLine(said) || `ssh ended with ${code}`) : undefined));
  stream.on("close", () => ssh.kill());
  return stream;
}

const fetched = new Map<string, Promise<void>>(); // a picture's path -> the promise of it being here
/** Has the pictures that a message names here. One that can't be had is only left out. */
async function withPictures(text: string) {
  await Promise.all([...new Set(text.match(PICTURES))].map((path) => {
    if (!fetched.has(path)) fetched.set(path, fetchPicture(path).catch((e) => { fetched.delete(path); log("no picture", path, e); }));
    return fetched.get(path);
  }));
  return text;
}
async function fetchPicture(path: string) {
  const here = `${APP_HOME}/${path}`;
  if (await access(here).then(() => true, () => false)) return;
  const data = await fileThere(`${bridge.appHome}/${path}`, PICTURE);
  await mkdir(`${APP_HOME}/mods/acp-view-assets`, { recursive: true });
  await writeFile(`${here}.${process.pid}.tmp`, data);
  await rename(`${here}.${process.pid}.tmp`, here);
}

/** A message with images: they are files here, so the bridge gets what is in them. `tell` says which couldn't go. */
async function withImages(text: string, tell: (text: string) => void) {
  let msg: FromPane;
  try { msg = JSON.parse(text); } catch { return text; }
  if (msg.t !== "prompt" || !msg.images?.length) return text;
  const images: { name: string; data: string }[] = [];
  let size = 0;
  for (const path of msg.images) {
    try {
      const data = await readFile(path);
      if (size + data.length > ATTACH) throw new Error("the images of one message can have 20 MB together");
      size += data.length;
      images.push({ name: basename(path), data: data.toString("base64") });
    } catch (e) { tell(`Could not attach ${path}: ${(e as Error).message}`); }
  }
  return JSON.stringify({ ...msg, images } satisfies Prompt);
}

/** Does jobs one after the other: messages keep their order while a file is on its way. */
function inOrder() {
  let last: Promise<unknown> = Promise.resolve();
  return (job: () => unknown) => (last = last.then(job).catch((e) => log(e)));
}

let target: string[], bridge: BridgeInfo, idle: NodeJS.Timeout | null = null;
const token = randomBytes(18).toString("base64url");
const wss = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPayload: FRAME, verifyClient: ({ req }: { req: IncomingMessage }) => new URL(req.url!, "http://x").searchParams.get("token") === token });
// Node takes a timer that was never set (null), which its types leave out.
declare function clearTimeout(timer: NodeJS.Timeout | null): void;
const armIdle = () => { clearTimeout(idle); if (!wss.clients.size) idle = setTimeout(() => end(0), IDLE_MS); };

wss.on("connection", (view, req) => {
  clearTimeout(idle);
  const id = new URL(req.url!, "http://x").searchParams.get("view") ?? "";
  const there = new WebSocket(`ws://127.0.0.1:${bridge.port}/?token=${bridge.token}&view=${encodeURIComponent(id)}`, { createConnection: () => tunnel(bridge.port), maxPayload: 0 });
  let reached = false;
  const opened = new Promise<number | void>((done) => { there.once("open", () => { reached = true; done(); }); there.once("close", done); });
  const up = inOrder(), down = inOrder();
  const send = (ws: WebSocket, text: string) => { if (ws.readyState === WebSocket.OPEN) ws.send(text); };
  const tell = (text: string) => send(view, JSON.stringify({ t: "notice", text } satisfies Notice));
  view.on("message", (data) => up(async () => { await opened; send(there, await withImages(String(data), tell)); }));
  there.on("message", (data) => down(async () => send(view, await withPictures(String(data)))));
  // Each side's last messages first: a view says that it is closing just before it goes.
  view.on("close", () => { up(async () => { await opened; there.close(); }); armIdle(); });
  there.on("close", () => down(() => view.close()));
  // Without a way to the bridge this relay is of no use. The view starts another, which finds out why.
  there.on("error", (e) => { log("bridge", e); if (!reached) end(0); });
  view.on("error", (e) => log("view", e));
});

async function say(what: RelayInfo) {
  await writeFile(`${INFO}.tmp`, JSON.stringify(what), { mode: 0o600 });
  await rename(`${INFO}.tmp`, INFO);
}
async function end(code: number) {
  if (!code) await unlink(INFO).catch(() => {});
  process.exit(code);
}
process.on("SIGTERM", () => end(0));
process.on("SIGINT", () => end(0));

try {
  await new Promise<void>((done, fail) => { wss.once("listening", done); wss.once("error", fail); });
  target = await sshTarget();
  bridge = JSON.parse(String(await fileThere(BRIDGE)));
  await say({ port: (wss.address() as AddressInfo).port, token, pid: process.pid, machine: MACHINE, bridge: BRIDGE });
  log("relay to", MACHINE, "port", bridge.port);
  armIdle();
} catch (e) {
  log("could not start", e);
  const refused = isRefusal((e as Error).message);
  await say({ error: `Can't connect to Claude on ${MACHINE}: ${(e as Error).message}${refused ? ` Run \`hc machine login ${MACHINE}\` in a terminal on this computer.` : ""}`, refused });
  await end(1);
}
