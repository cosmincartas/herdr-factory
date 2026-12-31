// FAKE-CLAUDE-AGENT-ACP
// The fake claude-agent-acp for the bridge tests: a real child process that speaks ACP's lines on stdio, as the
// bridge starts it (world.mjs copies this file to dist/index.js of a fake package of that name).
//
// It does nothing by itself. Each line it gets from the bridge is logged (to FAKE_ADAPTER_LOG, and to the test over
// a control connection on FAKE_ADAPTER_PORT). The test tells it what to write, and when:
//   { op: "write", items }       items are objects (written as a JSON line) or strings (as they are); all in ONE write
//   { op: "auto", method, result | error }   answers each request of that method at once, from now on
//   { op: "sync" }               sends a request of its own and waits for the bridge's answer: the bridge has then read
//                                every line that came before (the pipe keeps the order)
//   { op: "exit", code }         ends the process
// Every command is answered with { ack: n } when it is done. No fixed sleeps: the test waits for what it can see.
"use strict";
const net = require("node:net");
const fs = require("node:fs");

const control = net.connect(Number(process.env.FAKE_ADAPTER_PORT), "127.0.0.1");
const tell = (obj, done) => control.write(JSON.stringify(obj) + "\n", done);
control.on("connect", () => tell({ role: "adapter" }));
control.on("error", () => process.exit(96));
control.on("close", () => process.exit(0));

const auto = new Map(); // method -> { result } or { error }
const syncing = new Map(); // id -> n of the command that waits for its answer
let syncs = 0;
const write = (text) => process.stdout.write(text);
const line = (obj) => (typeof obj === "string" ? obj : JSON.stringify(obj)) + "\n";

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let at;
  while ((at = buf.indexOf("\n")) >= 0) {
    const raw = buf.slice(0, at);
    buf = buf.slice(at + 1);
    if (!raw.trim()) continue;
    fs.appendFileSync(process.env.FAKE_ADAPTER_LOG, raw + "\n");
    tell({ line: raw });
    let m = null;
    try { m = JSON.parse(raw); } catch {}
    if (m && m.id !== undefined && !m.method && syncing.has(m.id)) { tell({ ack: syncing.get(m.id) }); syncing.delete(m.id); }
    else if (m && m.id !== undefined && m.method && auto.has(m.method)) write(line({ jsonrpc: "2.0", id: m.id, ...auto.get(m.method) }));
  }
});
process.stdin.on("end", () => process.exit(0));
process.on("SIGTERM", () => tell({ signal: "SIGTERM" }, () => process.exit(0)));

let cmds = "";
control.setEncoding("utf8");
control.on("data", (d) => {
  cmds += d;
  let at;
  while ((at = cmds.indexOf("\n")) >= 0) {
    const c = JSON.parse(cmds.slice(0, at));
    cmds = cmds.slice(at + 1);
    run(c);
  }
});

function run(c) {
  switch (c.op) {
    case "write": write(c.items.map(line).join("")); return tell({ ack: c.n });
    case "auto": auto.set(c.method, c.error ? { error: c.error } : { result: c.result ?? {} }); return tell({ ack: c.n });
    case "sync": {
      const id = "sync-" + ++syncs;
      syncing.set(id, c.n);
      write(line({ jsonrpc: "2.0", id, method: "test/sync" }));
      return;
    }
    case "exit": return tell({ ack: c.n }, () => process.exit(c.code ?? 0));
  }
}
