// Loads this repository's views in node: `herdr` answers from `host`, and elements record what was
// called on them. Import it before a mod.
import { registerHooks } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const folders = ["../../mods/runs", "../../mods/factory-tabs", "../../mods/issues", "../../mods/factory-worktree", "../../mods/factory-side", "../../mods/factory", "../../mods/factory-new-menu", "../runs", "../acp", "../ui"].map((f) => new URL(f + "/", import.meta.url));
// The names to fake are read from these folders, and from a mod's views/, logic/ and data/.
const sources = folders.flatMap((dir) => [dir, ...["views/", "logic/", "data/"].map((f) => new URL(f, dir)).filter((sub) => existsSync(sub))]);
const NAMES = new Set(sources.flatMap((dir) => readdirSync(dir).filter((f) => /\.[jt]s$/.test(f))
  .flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/import \{([^}]*)\} from "herdr"/g)].flatMap((m) => m[1].split(",").map((x) => x.trim()).filter((x) => !x.startsWith("type "))))));

/** What the `herdr` module answers; a test replaces what it needs. */
const world = globalThis as any; // where the fake modules below find what they call
export const host: any = (world.fakeHost = {});
export function resetHost(more?: Record<string, any>) {
  for (const k of Object.keys(host)) delete host[k];
  delete world[Symbol.for("herdr-factory.runs.v1")];
  const saved = new Map<string, string>();
  world.localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: unknown) => { saved.set(k, String(v)); } };
  Object.assign(host, {
    appHome: () => "/app", home: () => "/home/me", checking: () => false, props: () => ({}), spaces: () => [], panes: () => [], terminals: () => [],
    theme: () => new Proxy({}, { get: (_t: object, k) => `<${String(k)}>` }), settings: () => ({ zoom: 1 }), layoutOptions: () => ({}), nextCommand: () => new Promise(() => {}),
    window: () => ({ platform: "linux", visible: true }),
    watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }),
    ...more,
  });
}

const js = (source: string) => ({ url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true });
const HERDR = [...NAMES].map((n) => `export const ${n} = (...a) => globalThis.fakeHost.${n}?.(...a) ?? null;`).join("\n");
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
  return el;
};
const make = (names: string[]) => names.map((n) => `export const ${n} = (...a) => globalThis.fakeElement("${n}", ...a);`).join("\n");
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

world.fakeInputCx = { notify() {}, stop_propagation() {}, spawn: (body: (cx: any) => unknown) => { Promise.resolve().then(() => body(world.fakeInputCx)); }, timer: { after: (_ms: number, f: unknown) => { world.fakeInputCx.later = f; } } };

/** A copy's cx: tasks run, timers only when a test calls them. */
export function fakeCx() {
  const cx = {
    redraws: 0, timers: [] as [number, any][],
    notify: () => { cx.redraws++; }, stop_propagation() {}, focus_handle: () => ({ focus() {} }),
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
export const byId = (el: any, id: string) => all(el).find((x) => called(x, "id")?.[0] === id) ?? null;
/** Everything it says, Markdown included. */
export const says = (el: any) => all(el).flatMap((x) => [...(x.fake.tag === "markdown" ? [x.fake.args[1]] : []), ...kids(x).filter((k) => typeof k === "string")]).join("\n");
export const click = (el: any, id: string, cx: unknown) => called(byId(el, id), "on_click")![0]({}, cx);
