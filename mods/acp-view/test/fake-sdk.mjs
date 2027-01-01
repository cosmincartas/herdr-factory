// FAKE-CLAUDE-AGENT-SDK
// The fake @anthropic-ai/claude-agent-sdk of every test world (world.mjs copies this file to index.js of a fake package).
// It runs in the bridge's process (commands.mjs, sdk-agent.mjs) and, with { realAdapter: true }, in the real adapter's.
// It does nothing by itself: it reports each call over a control connection on FAKE_ADAPTER_PORT and does what the test says.
//
// What a test does, on w.sdk of makeWorld() (each op is acked before its promise resolves):
//   await w.sdk.query(n = 1)            the nth session query(): { q, options, lookup }. options is what query() got, as JSON
//                                       (a function is its name or "function", an AbortController is "AbortController").
//   await w.sdk.pushed(n = 1)           the nth message read from a session query's prompt iterable (its uuid and all)
//   await w.sdk.called(method, n = 1)   the nth call of that method: { called, q, args }. Methods of a query (interrupt,
//                                       setModel, setPermissionMode, applyFlagSettings, getSettings, close, …) and the SDK's
//                                       own functions (resolveSettings, …; no q). w.sdk.calls has every report in order.
//   await w.sdk.frame(msg, …)           the query yields these SDK messages, in order
//   const c = await w.sdk.canUseTool(name, input, options)   calls options.canUseTool; await c.returned gives its result
//   await w.sdk.canUseToolAhead([msg, …], name, input, options)   the same, with those messages given to the query but not
//                                       read yet
//   await w.sdk.hook(event, input, toolUseID)                calls every callback of options.hooks[event] (no matcher is
//                                       applied); .returned is the list of their results
//   await w.sdk.elicit(request)         calls options.onElicitation; .returned
//   await w.sdk.dialog(dialog)          calls options.onUserDialog; .returned
//   await w.sdk.abort(c.n)              aborts the signal that callback got (.returned still waits for the callback)
//   await w.sdk.answer(method, value)   what that method gives from now on, in every query and process
//   await w.sdk.fail(method, message)   it rejects from now on
//   await w.sdk.hold(method)            it waits for the next answer() or fail()
//   await w.sdk.end() / w.sdk.crash(message)   the query's iterator ends, or throws
//   await w.sdk.release(commands)       answer("supportedCommands", commands), once commands.mjs has opened its query
//   await w.sdk.opened                  what the lookup of commands.mjs was opened with
// An answer that must be there before the first call (the real adapter asks while the bridge starts) goes in
// makeWorld({ sdkAnswers: { method: { value } | { error } | { hold: true } } }).
// frame, the callbacks, end and crash go to the latest session query. For another one, give what w.sdk.query(n) gave:
// frameOn(query, …msgs), end(query), crash(message, query), canUseTool(name, input, options, query), hook(…, query).
//
// A lookup is a query with persistSession: false and strictMcpConfig: true (commands.mjs): it is not counted by
// query(n), and its supportedCommands() waits for release(). interrupt() aborts the signals of the open callbacks and
// gives { still_queued: [], cancelled: [] }, unless an answer says otherwise.

import net from "node:net";

const answers = new Map(); // method -> { value } | { error } | { hold }
const held = new Map(); // method -> resolvers that wait for the next answer
const queries = [];
const signals = new Map(); // n of a callback -> { query, controller }
let control = null, ready = null, waiting = 0;

const text = (value) => JSON.stringify(value, (key, v) =>
  typeof v === "function" ? v.name || "function" : v instanceof AbortController ? "AbortController" : v);
const tell = (obj) => link().write(text(obj) + "\n");

function link() {
  if (control) return control;
  control = net.connect(Number(process.env.FAKE_ADAPTER_PORT), "127.0.0.1");
  control.unref(); // only a call that waits keeps the process running (see answer)
  control.on("error", () => {});
  let go;
  ready = new Promise((r) => (go = r));
  let buf = "";
  control.setEncoding("utf8");
  control.on("data", (d) => {
    buf += d;
    let at;
    while ((at = buf.indexOf("\n")) >= 0) {
      const c = JSON.parse(buf.slice(0, at));
      buf = buf.slice(at + 1);
      if (c.op === "ready") { for (const [m, a] of Object.entries(c.answers)) answers.set(m, a); go(); }
      else run(c);
    }
  });
  control.write('{"role":"sdk"}\n');
  return control;
}

function set(method, answer) {
  answers.set(method, answer);
  if (!answer.hold) for (const resolve of held.get(method)?.splice(0) ?? []) resolve(answer);
}

/** The answer of a method: what the test set, else what a fresh Claude Code would say. */
async function answer(method, fallback, hold = false) {
  link().ref();
  waiting++;
  try {
    await ready;
    let a = answers.get(method);
    if (a?.hold || (!a && hold)) a = await new Promise((r) => (held.get(method) ?? held.set(method, []).get(method)).push(r));
    if (!a) return fallback();
    if (a.error !== undefined) throw new Error(a.error);
    return a.value;
  } finally {
    if (--waiting === 0) control.unref();
  }
}

const MODELS = [
  { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default (recommended)", description: "Opus 5.6" },
  { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus", description: "Opus 5.6" },
  { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku", description: "Haiku 5.5" },
].map((m) => ({ ...m, supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"], supportsAutoMode: true }));
const COMMANDS = [{ name: "compact", description: "Compact the conversation", argumentHint: "", builtin: true }];

const DEFAULTS = {
  initializationResult: (q) => ({ commands: COMMANDS, agents: [], models: MODELS, output_style: "default", available_output_styles: ["default"],
    account: {}, current_permission_mode: q.options.permissionMode ?? "default", fast_mode_state: "off", claude_code_version: "0.0.0-fake" }),
  getSettings: () => ({ effective: {}, sources: [], applied: { model: "claude-opus-5-6", effort: "high", ultracode: false, ultracodeAvailable: true } }),
  supportedCommands: () => COMMANDS,
  supportedModels: () => MODELS,
  supportedAgents: () => [],
  mcpServerStatus: () => [],
  accountInfo: () => ({}),
  getContextUsage: () => ({ categories: [], totalTokens: 0, maxTokens: 1000000, rawMaxTokens: 1000000, percentage: 0, model: "claude-opus-5-6" }),
  setPermissionMode: (q, [mode]) => ({ mode }),
  setMcpServers: () => ({ added: [], removed: [], errors: {} }),
  interrupt: () => ({ still_queued: [], cancelled: [] }),
};
const METHODS = ["interrupt", "setPermissionMode", "setMcpPermissionModeOverride", "setModel", "setMaxThinkingTokens", "applyFlagSettings",
  "updateSettings", "initializationResult", "reinitialize", "supportedCommands", "supportedModels", "supportedAgents", "mcpServerStatus",
  "getContextUsage", "getSettings", "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET", "readFile", "reloadPlugins", "reloadSkills",
  "reloadOutputStyles", "accountInfo", "rewindFiles", "seedReadState", "reconnectMcpServer", "toggleMcpServer", "readMcpResource",
  "setMcpServers", "streamInput", "stopTask", "backgroundTasks"];

const abortAll = (query) => { for (const s of signals.values()) if (s.query === query) s.controller.abort(); };

export function query({ prompt, options = {} }) {
  const q = queries.length + 1;
  const lookup = options.persistSession === false && options.strictMcpConfig === true;
  const items = [], takers = [];
  let closed = false;
  const give = () => {
    while (takers.length && (items.length || closed)) {
      const [ok, no] = takers.shift();
      const item = items.shift();
      if (item?.error !== undefined) { closed = true; no(new Error(item.error)); }
      else if (item?.message !== undefined) ok({ value: item.message, done: false });
      else { closed = true; ok({ value: undefined, done: true }); }
    }
  };
  let stopped;
  const aborted = new Promise((_, no) => (stopped = () => no(new Error("aborted"))));
  aborted.catch(() => {});
  const end = () => { closed = true; abortAll(self); give(); };
  const self = {
    q,
    options,
    feed(item) { items.push(item); give(); },
    next: () => new Promise((ok, no) => { takers.push([ok, no]); give(); }),
    return: async () => { end(); return { value: undefined, done: true }; },
    throw: async (e) => { end(); throw e; },
    close() { tell({ called: "close", q, args: [] }); stopped(); end(); },
    [Symbol.asyncIterator]() { return this; },
    [Symbol.asyncDispose]: async () => end(),
  };
  for (const method of METHODS) {
    self[method] = async (...args) => {
      tell({ called: method, q, args });
      if (method === "interrupt") abortAll(self);
      const fallback = () => DEFAULTS[method]?.(self, args);
      return Promise.race([answer(method, fallback, lookup && method === "supportedCommands"), aborted]);
    };
  }
  queries.push(self);
  tell({ called: "query", q, lookup, options });
  options.abortController?.signal.addEventListener("abort", () => { stopped(); end(); });
  (async () => {
    if (typeof prompt === "string") return tell({ called: "push", q, lookup, message: prompt });
    for await (const message of prompt) tell({ called: "push", q, lookup, message });
    tell({ called: "prompt_end", q, args: [] });
  })().catch((e) => tell({ called: "prompt_error", q, args: [e.message] }));
  return self;
}

/** A callback of the options, as Claude Code calls it; what it gives goes to the test as { returned: n }. */
async function call(c, target) {
  const controller = new AbortController();
  signals.set(c.n, { query: target, controller });
  const asked = { signal: controller.signal, requestId: "req_" + c.n };
  const { options } = target;
  const has = (name) => { if (typeof options[name] !== "function") throw new Error("query() got no " + name); return options[name]; };
  try {
    let value;
    if (c.op === "canUseTool") value = await has("canUseTool")(c.name, c.input, { toolUseID: "toolu_" + c.n, ...asked, ...c.options });
    else if (c.op === "elicit") value = await has("onElicitation")(c.request, asked);
    else if (c.op === "dialog") value = await has("onUserDialog")(c.dialog, asked);
    else {
      value = [];
      for (const matcher of options.hooks?.[c.event] ?? []) for (const hook of matcher.hooks) value.push(await hook({ hook_event_name: c.event, ...c.input }, c.toolUseID, asked));
    }
    tell({ returned: c.n, value: value ?? null });
  } catch (e) {
    tell({ returned: c.n, error: e.message });
  } finally {
    signals.delete(c.n);
  }
}

function run(c) {
  const ack = (error) => tell({ ack: c.n, error });
  if (c.op === "answer") { set(c.method, c.answer); return ack(); }
  if (c.op === "abort") { const s = signals.get(c.of); s?.controller.abort(); return ack(s ? undefined : "no open callback " + c.of); }
  const target = c.q ? queries[c.q - 1] : queries.findLast((x) => !(x.options.persistSession === false && x.options.strictMcpConfig === true));
  if (!target) return ack("no query to " + c.op);
  if (c.op === "frames") for (const message of c.messages) target.feed({ message });
  else if (c.op === "end") target.feed({});
  else if (c.op === "throw") target.feed({ error: c.message });
  else {
    for (const message of c.messages ?? []) target.feed({ message });
    call(c, target);
  }
  ack();
}

// The SDK's own functions, which the adapter and the agents import beside query().
async function fn(name, args, fallback) {
  tell({ called: name, args });
  return answer(name, fallback);
}
export const resolveSettings = (...args) => fn("resolveSettings", args, () => ({ effective: {}, provenance: {}, sources: [] }));
export const filterEscalatingDefaultMode = (resolved) => resolved?.effective ?? {};
export const matchDeniedModels = (...args) => fn("matchDeniedModels", args, () => ({ denied: args[0].map((id) => (args[1] ?? []).some((entry) => id.includes(entry))), warnings: [] }));
export const listSessions = (...args) => fn("listSessions", args, () => []);
export const getSessionInfo = (...args) => fn("getSessionInfo", args, () => undefined);
// With a store, the records it loads are what is read: told apart, and with those records in its place.
export const getSessionMessages = async (id, options) => (options?.sessionStore
  ? fn("getSessionMessagesFromStore", [id, await options.sessionStore.load()], () => [])
  : fn("getSessionMessages", [id], () => []));
export const listSubagents = (...args) => fn("listSubagents", args, () => []);
export const getSubagentMessages = (...args) => fn("getSubagentMessages", args, () => []);
export const deleteSession = (...args) => fn("deleteSession", args, () => undefined);
export const forkSession = (...args) => fn("forkSession", args, () => ({ sessionId: "forked" }));
// The answer is the records of the file.
export const importSessionToStore = async (id, store, options) => {
  const records = await fn("importSessionToStore", [id, options], () => []);
  if (records?.length) await store.append({ sessionId: id }, records);
};
export const USAGE_LIMIT_ERROR_PREFIXES = [];
