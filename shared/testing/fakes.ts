// Loads this repository's views in node: `herdr` answers from `host` and records its calls, and elements record what
// was called on them. Import it before a mod. clock.ts has a cx with manual time, scripted.ts a host that answers like
// Herdr's (commands, watches, shared values).
import { registerHooks } from "node:module";
import { readFileSync, readdirSync } from "node:fs";

// The names the fake `herdr` exports: every one that a mod or shared/ imports from it.
const code = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => {
  if (f.name.startsWith(".") || f.name === "node_modules" || f.name === "test") return [];
  if (f.isDirectory()) return code(new URL(f.name + "/", dir));
  return /\.[jt]s$/.test(f.name) ? [new URL(f.name, dir)] : [];
});
const NAMES = new Set([new URL("../../mods/", import.meta.url), new URL("../", import.meta.url)].flatMap(code)
  .flatMap((f) => [...readFileSync(f, "utf8").matchAll(/import \{([^}]*)\} from "herdr"/g)])
  .flatMap((m) => m[1]!.split(",").map((x) => x.trim().split(/\s+as\s+/)[0]!).filter((x) => /^[A-Za-z_$][\w$]*$/.test(x))));

/** What the `herdr` module answers; a test replaces what it needs. */
const world = globalThis as any; // where the fake modules below find what they call
export const host: any = (world.fakeHost = {});

/** The calls of `herdr` since the last resetHost, by name: `calls.exec`, `calls.run`, … A name never called is []. */
export const calls: Record<string, any[]> = new Proxy({} as Record<string, any[]>, { get: (t, k: string) => (t[k] ??= []) });
// What a recorded call is: an object for these, else its one argument (or all of them).
const FIELDS: Record<string, string[]> = { exec: ["command", "args", "options"], hc: ["args", "options"], run: ["name", "args"], readTextFile: ["path", "options"], writeTextFile: ["path", "text", "expected"], setShared: ["key", "value"] };
// Herdr answers these with a promise, so the fake does too, whatever the host returns.
const ASYNC = new Set(["exec", "readTextFile"]);

/** A command's name, a RegExp over the name and its arguments, or a predicate. */
type Matcher = string | RegExp | ((command: string, args: string[], options: any) => boolean);
const routes: [Matcher, (command: string, args: string[], options: any) => unknown][] = [];
/** Answers the exec calls that match, before `host.exec`. The first that matches counts. */
export const onExec = (matcher: Matcher, handler: (command: string, args: string[], options: any) => unknown) => { routes.push([matcher, handler]); };
const matches = (m: Matcher, command: string, args: string[], options: any) =>
  typeof m === "function" ? m(command, args, options) : m instanceof RegExp ? m.test([command, ...args].join(" ")) : m === command;

world.fakeCall = (name: string, a: any[]) => {
  if (name === "exec") a = [a[0], a[1] ?? [], a[2] ?? {}];
  const fields = FIELDS[name];
  calls[name]!.push(fields ? Object.fromEntries(fields.map((f, i) => [f, a[i]])) : a.length === 1 ? a[0] : a);
  let answer: unknown;
  try {
    const route = name === "exec" ? routes.find(([m]) => matches(m, a[0], a[1], a[2])) : undefined;
    answer = route ? route[1](a[0], a[1], a[2]) : host[name]?.(...a) ?? null;
  } catch (e) {
    // `host.rejects`: a fixture of an async call that throws rejects, as Herdr's does.
    if (host.rejects && ASYNC.has(name)) return Promise.reject(e);
    throw e;
  }
  return ASYNC.has(name) && typeof (answer as any)?.then !== "function" ? Promise.resolve(answer) : answer;
};

export function resetHost(more?: Record<string, any>) {
  for (const k of Object.keys(host)) delete host[k];
  for (const k of Object.keys(calls)) delete calls[k];
  routes.length = 0;
  delete world[Symbol.for("herdr-factory.runs.v1")];
  const saved = new Map<string, string>();
  world.localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: unknown) => { saved.set(k, String(v)); }, removeItem: (k: string) => { saved.delete(k); } };
  Object.assign(host, {
    appHome: () => "/app", home: () => "/home/me", checking: () => false, props: () => ({}), spaces: () => [], panes: () => [], terminals: () => [],
    theme: () => new Proxy({}, { get: (_t: object, k) => `<${String(k)}>` }), settings: () => ({ zoom: 1 }), layoutOptions: () => ({}), nextCommand: () => new Promise(() => {}),
    window: () => ({ platform: "linux", visible: true }),
    watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }),
    ...more,
  });
}

const js = (source: string) => ({ url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true });
const HERDR = [...NAMES].map((n) => `export const ${n} = (...a) => globalThis.fakeCall("${n}", a);`).join("\n");
// `when` runs its branch, so a tree holds what a person would see.
world.fakeElement = (tag: string, ...args: any[]) => {
  const calls: any[][] = [];
  const el: any = new Proxy({}, { get: (_t, k) => {
    if (k === "fake") return { tag, args, calls };
    if (typeof k === "symbol" || k === "then") return undefined;
    return (...a: any[]) => {
      if (k === "when") { if (a[0]) a[1](el); } else calls.push([k, ...a]);
      return el;
    };
  } });
  world.fakeBuilt?.push(el);
  return el;
};
/** Every element that `draw` constructs, in order, whether it ends up in a tree or not. */
export function constructed(draw: () => unknown) {
  const built: any[] = [];
  world.fakeBuilt = built;
  try { draw(); } finally { delete world.fakeBuilt; }
  return built;
}
const make = (names: string[]) => names.map((n) => `export const ${n} = (...a) => globalThis.fakeElement("${n}", ...a);`).join("\n");
const SOCKET = 'export const WebSocket = { connect: (...a) => globalThis.fakeCall("connect", a) };';
const KIT = make(["div", "svg", "image"]) + "\nexport class View {}";
const BASE = make(["h_flex", "v_flex"]) + `
export const TextView = { markdown: (...a) => globalThis.fakeElement("markdown", ...a), html: (...a) => globalThis.fakeElement("html", ...a) };
export const Button = { new: (id) => globalThis.fakeElement("button").id(id) };
export const Switch = { new: (id) => globalThis.fakeElement("switch").id(id) };
export const Scrollbar = { horizontal: () => globalThis.fakeElement("scrollbar"), vertical: () => globalThis.fakeElement("scrollbar") };
export const Popover = { new: (id) => globalThis.fakeElement("popover").id(id) };
export const Input = { new: (state) => globalThis.fakeElement("input", state) };
export const Textarea = { new: (state) => globalThis.fakeElement("input", state) };
export const TextareaState = { new: (options) => InputState.new(options) };
export const Editor = Textarea;
export const EditorState = TextareaState;
// A handler gets \`(event, cx)\`: \`host.inputCx\`, else a cx of its own. \`set_value\` tells "change" unless \`host.quietSet\`.
export const InputState = { new: ({ value = "" } = {}) => {
  const on = {};
  let spans = [];   // inline tokens, as { range, token }; set_value also empties them
  const state = {
    focused: false,
    value: () => value,
    set_value(v) { value = v; spans = []; if (!globalThis.fakeHost.quietSet) state.tell("change"); },
    set_masked(masked) { this.masked = masked; },
    set_selected_range(range) { state.selected = range; },
    set_auto_grow() {}, set_marks() {}, release() {},
    tokens: () => spans,
    selected_range: () => state.selected ?? { start: value.length, end: value.length },
    replace(text) { const r = state.selected_range(); spans = spans.filter((s) => s.range.end <= r.start || s.range.start >= r.end); value = value.slice(0, r.start) + text + value.slice(r.end); },
    replace_range_with_token(range, token) { spans = [...spans, { range, token }]; },
    on: (event, f) => { (on[event] ??= []).push(f); },
    tell(event, e = {}, cx = globalThis.fakeHost.inputCx ?? globalThis.fakeInputCx) { for (const f of on[event] ?? []) f(e, cx); },
    focus() { state.focused = true; state.tell("focus"); },
    blur() { state.focused = false; state.tell("blur"); },
  };
  return state;
} };
// A row is taken as 24 px tall; a test sets what a layout would give.
export class ScrollHandle {
  static new() { return new this(); }
  at = null; calls = []; y = 0; width = 0; height = 0;
  scroll_to_item(i, strategy = "top") { this.at = i; this.calls.push(["scroll_to_item", i, strategy]); this.y = i * 24; }
  scroll_to_bottom() { this.calls.push(["scroll_to_bottom"]); }
  offset() { return { x: 0, y: this.y }; }
  viewport_size() { return { width: this.width, height: this.height }; }
  set_offset(y) { this.y = y; return this; }
  set_viewport(height, width = 400) { this.height = height; this.width = width; return this; }
}
export const v_virtual_list = (...a) => globalThis.fakeElement("vlist", ...a);
export class VirtualListScrollHandle extends ScrollHandle {
  static new() { const handle = new this(); handle.calls.push(["new"]); return handle; }
}`;
registerHooks({ resolve: (name, context, next) => (name === "herdr" ? js(HERDR) : name === "gpui-kit" ? js(KIT) : name === "gpui-base" ? js(BASE) : name === "websocket" ? js(SOCKET) : next(name, context)) });

world.fakeInputCx = { notify() {}, stop_propagation() {}, spawn: (body: (cx: any) => unknown) => { Promise.resolve().then(() => body(world.fakeInputCx)); }, timer: { after: (_ms: number, f: unknown) => { world.fakeInputCx.later = f; } } };

/** A copy's cx: tasks run, timers only when a test calls them. clock.ts has one with time. */
export function fakeCx() {
  const cx = {
    redraws: 0, timers: [] as [number, any][],
    notify: () => { cx.redraws++; }, stop_propagation() {},
    focus_handle: () => {
      const handle = { focused: false, focusCalls: 0, focus() { handle.focused = true; handle.focusCalls++; }, is_focused: () => handle.focused };
      return handle;
    },
    sleep: (ms?: number) => (ms ? new Promise<void>(() => {}) : Promise.resolve()),
    spawn: (body: (cx: any) => unknown) => { Promise.resolve().then(() => body(cx)); },
    timer: { every: (ms: number, f: unknown) => cx.timers.push([ms, f]), after: (ms: number, f: unknown) => cx.timers.push([ms, f]) },
  };
  return cx;
}
export const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((go) => setImmediate(go)); };

// ---------- reading a tree ----------

// A popover's trigger, and its content while it is open.
const kids = (el: any): any[] => el.fake.calls.filter(([k]: any[]) => k === "child" || k === "children" || k === "trigger" || (k === "content" && called(el, "open")?.[0]))
  .flatMap(([, ...a]: any[]) => a.flat());
/** Every element, depth first. */
export const all = (el: any): any[] => [el, ...kids(el).filter((k) => k?.fake).flatMap(all)];
export const called = (el: any, name: string): any[] | undefined => el.fake.calls.find(([k]: any[]) => k === name)?.slice(1);
/** The virtual lists of a tree. A list's arguments are its id, count, sizes, key of a row and renderer of a range. */
export const lists = (el: any) => all(el).filter((x) => x.fake.tag === "vlist");
export const byId = (el: any, id: string) => all(el).find((x) => called(x, "id")?.[0] === id) ?? null;
/** Everything it says, Markdown included. */
export const says = (el: any) => all(el).flatMap((x) => [...(x.fake.tag === "markdown" ? [x.fake.args[1]] : []), ...kids(x).filter((k) => typeof k === "string")]).join("\n");
export const click = (el: any, id: string, cx: unknown) => called(byId(el, id), "on_click")![0]({}, cx);
