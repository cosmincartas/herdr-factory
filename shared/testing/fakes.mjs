// Loads this repository's views in node: `herdr` answers from `host`, and elements record what was
// called on them. Import it before a mod.
import { registerHooks } from "node:module";
import { readFileSync, readdirSync } from "node:fs";

const folders = ["../../mods/runs", "../../mods/factory-tabs", "../../mods/issues", "../../mods/factory-worktree", "../../mods/factory-side", "../../mods/factory", "../../mods/factory-new-menu", "../runs", "../acp", "../ui"].map((f) => new URL(f + "/", import.meta.url));
const NAMES = new Set(folders.flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith(".js"))
  .flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/import \{([^}]*)\} from "herdr"/g)].flatMap((m) => m[1].split(",").map((x) => x.trim())))));

/** What the `herdr` module answers; a test replaces what it needs. */
export const host = (globalThis.fakeHost = {});
export function resetHost(more) {
  for (const k of Object.keys(host)) delete host[k];
  delete globalThis[Symbol.for("herdr-factory.runs.v1")];
  const saved = new Map();
  globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => { saved.set(k, String(v)); } };
  Object.assign(host, {
    appHome: () => "/app", home: () => "/home/me", checking: () => false, props: () => ({}), spaces: () => [], panes: () => [], terminals: () => [],
    theme: () => new Proxy({}, { get: (_t, k) => `<${String(k)}>` }), settings: () => ({ zoom: 1 }), layoutOptions: () => ({}), nextCommand: () => new Promise(() => {}),
    window: () => ({ platform: "linux", visible: true }),
    watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }),
    ...more,
  });
}

const js = (source) => ({ url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true });
const HERDR = [...NAMES].map((n) => `export const ${n} = (...a) => globalThis.fakeHost.${n}?.(...a) ?? null;`).join("\n");
// `when` runs its branch, so a tree holds what a person would see.
globalThis.fakeElement = (tag, ...args) => {
  const calls = [];
  const el = new Proxy({}, { get: (_t, k) => {
    if (k === "fake") return { tag, args, calls };
    if (typeof k === "symbol" || k === "then") return undefined;
    return (...a) => {
      if (k === "when") { if (a[0]) a[1](el); } else calls.push([k, ...a]);
      return el;
    };
  } });
  return el;
};
const make = (names) => names.map((n) => `export const ${n} = (...a) => globalThis.fakeElement("${n}", ...a);`).join("\n");
const KIT = make(["div", "svg", "image"]) + "\nexport class View {}";
const BASE = make(["h_flex", "v_flex"]) + `
export const TextView = { markdown: (...a) => globalThis.fakeElement("markdown", ...a) };
export const Button = { new: (id) => globalThis.fakeElement("button").id(id) };
export const Switch = { new: (id) => globalThis.fakeElement("switch").id(id) };
export const Scrollbar = { horizontal: () => globalThis.fakeElement("scrollbar"), vertical: () => globalThis.fakeElement("scrollbar") };
export const Popover = { new: (id) => globalThis.fakeElement("popover").id(id) };
export const Input = { new: (state) => globalThis.fakeElement("input", state) };
export const Textarea = { new: (state) => globalThis.fakeElement("input", state) };
export const TextareaState = { new: (options) => InputState.new(options) };
export const InputState = { new: ({ value = "" } = {}) => {
  const on = {}, tell = (event) => on[event]?.({}, globalThis.fakeInputCx);
  return { value: () => value, set_value(v) { value = v; tell("change"); }, set_masked(masked) { this.masked = masked; }, on: (event, f) => { on[event] = f; }, focus: () => tell("focus"), tell };
} };
export const ScrollHandle = { new: () => ({ scroll_to_item() {} }) };
export const v_virtual_list = (...a) => globalThis.fakeElement("vlist", ...a);
export const VirtualListScrollHandle = { new: () => ({ at: null, scroll_to_item(i) { this.at = i; } }) };`;
registerHooks({ resolve: (name, context, next) => (name === "herdr" ? js(HERDR) : name === "gpui-kit" ? js(KIT) : name === "gpui-base" ? js(BASE) : next(name, context)) });

globalThis.fakeInputCx = { notify() {}, stop_propagation() {}, spawn: (body) => { Promise.resolve().then(() => body(globalThis.fakeInputCx)); }, timer: { after: (_ms, f) => { globalThis.fakeInputCx.later = f; } } };

/** A copy's cx: tasks run, timers only when a test calls them. */
export function fakeCx() {
  const cx = {
    redraws: 0, timers: [],
    notify: () => { cx.redraws++; }, stop_propagation() {}, focus_handle: () => ({ focus() {} }),
    sleep: (ms) => (ms ? new Promise(() => {}) : Promise.resolve()),
    spawn: (body) => { Promise.resolve().then(() => body(cx)); },
    timer: { every: (ms, f) => cx.timers.push([ms, f]), after: (ms, f) => cx.timers.push([ms, f]) },
  };
  return cx;
}
export const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate); };

// ---------- reading a tree ----------

// A popover's trigger, and its content while it is open.
const kids = (el) => el.fake.calls.filter(([k]) => k === "child" || k === "children" || k === "trigger" || (k === "content" && called(el, "open")?.[0]))
  .flatMap(([, ...a]) => a.flat());
/** Every element, depth first. */
export const all = (el) => [el, ...kids(el).filter((k) => k?.fake).flatMap(all)];
export const called = (el, name) => el.fake.calls.find(([k]) => k === name)?.slice(1);
export const byId = (el, id) => all(el).find((x) => called(x, "id")?.[0] === id) ?? null;
/** Everything it says, Markdown included. */
export const says = (el) => all(el).flatMap((x) => [...(x.fake.tag === "markdown" ? [x.fake.args[1]] : []), ...kids(x).filter((k) => typeof k === "string")]).join("\n");
export const click = (el, id, cx) => called(byId(el, id), "on_click")[0]({}, cx);
