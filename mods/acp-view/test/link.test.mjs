// node --test mods/acp-view/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// link.js with Herdr's modules replaced: `host.connect` makes the sockets.
const host = globalThis.linkHost = { connect: null, info: JSON.stringify({ pid: 1, port: 5, token: "t" }) };
const module = (src) => JSON.stringify("data:text/javascript," + encodeURIComponent(src));
const source = (await readFile(new URL("../link.js", import.meta.url), "utf8"))
  .replace('"websocket"', () => module("export const WebSocket = { connect: (url) => linkHost.connect(url) };"))
  .replace('"herdr"', () => module(`export const exec = async () => ({ code: 0 }), hc = exec, appHome = () => "", home = appHome,
    readTextFile = async () => linkHost.info, spaces = () => [];`));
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
