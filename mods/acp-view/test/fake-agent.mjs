// The fake agent of the bridge test (bridge.test.mjs): it takes the place of acp-agent.mjs in a copy of bridge/ (see
// world.mjs), so the real bridge.mjs runs against the interface of agent.mjs and nothing else.
//
// It does nothing by itself. Every call of the bridge is told to the test over a control connection (FAKE_AGENT_PORT), as
// { call, n, args }; an undefined argument is { undefined: true }. start, clear, prompt, setMode and setConfig then wait
// until the test settles them. The test sends, one JSON line each (all answered with { ack }):
//   { op: "emit", event, from }         calls emit(event, from) now, in the tick of this line
//   { op: "settle", id, ok, value | message, again }   resolves or rejects the call with that n; `again` is set on the Error
//   { op: "readMode" }                  answers with what the mode of the last clear() says now
//   { op: "batch", ops }                the ops in one tick
// Its session says agent.name "fake": a copy that loaded another agent fails at once in the test.

import net from "node:net";

export function createAgent({ emit }) {
  const control = net.connect(Number(process.env.FAKE_AGENT_PORT), "127.0.0.1");
  control.setEncoding("utf8");
  control.on("error", () => {});
  const tell = (m) => control.write(JSON.stringify(m, (_, v) => (v === undefined ? { undefined: true } : v)) + "\n");
  const pending = new Map();
  let n = 0;
  let modeNow = () => null;

  const call = (name, args, settles) => {
    const id = ++n;
    tell({ call: name, n: id, args });
    if (settles) return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };

  function run(c) {
    switch (c.op) {
      case "emit": return emit(c.event, c.from);
      case "settle": {
        const p = pending.get(c.id);
        pending.delete(c.id);
        return c.ok ? p.resolve(c.value) : p.reject(Object.assign(new Error(c.message), c.again ? { again: true } : {}));
      }
      case "readMode": return tell({ mode: modeNow() });
      case "batch": return c.ops.forEach(run);
    }
  }
  let buf = "";
  control.on("data", (d) => {
    buf += d;
    let at;
    while ((at = buf.indexOf("\n")) >= 0) {
      const c = JSON.parse(buf.slice(0, at));
      buf = buf.slice(at + 1);
      run(c);
      tell({ ack: c.n });
    }
  });

  return {
    start: (options) => call("start", [options], true),
    clear: ({ mode }) => { modeNow = mode; return call("clear", [{ mode: mode() }], true); },
    prompt: (blocks) => call("prompt", [blocks], true),
    stop: () => void call("stop", [], false),
    permit: (id, optionId) => void call("permit", [id, optionId], false),
    answer: (id, action, content) => void call("answer", [id, action, content], false),
    setMode: (modeId) => call("setMode", [modeId], true),
    setConfig: (configId, value) => call("setConfig", [configId, value], true),
    close: () => void call("close", [], false),
  };
}
