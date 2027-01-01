// Measures what a drawn tree of the fakes (shared/testing/fakes.ts) shows: the contrast of every text, mark and stage
// bar against what is behind it, with the themes' real colours (themes.json).
import { readFileSync } from "node:fs";
import { called } from "../../../shared/testing/fakes.ts";

// The app keeps what was set last, as `bg` after `bg` in a chosen button.
const last = (el, name) => el.fake.calls.findLast(([k]) => k === name)?.slice(1);

const { _note, ...all } = JSON.parse(readFileSync(new URL("./themes.json", import.meta.url), "utf8"));
export const THEMES = Object.entries(all);

const rgba = (hex) => {
  const n = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return [...n, hex.length > 7 ? parseInt(hex.slice(7), 16) / 255 : 1];
};
const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
const light = (c) => {
  const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

const MARKS = ["!", "✕", "–", "●", "✓", "○"];
// What is exempt, and nothing else: decoration that carries no information, and controls that are off.
const EXEMPT = [
  ["the ▾ of a field", (el, text) => text === "▾" || text === "▴"],
  ["a project's square: its name is beside it", (el) => called(el, "size")?.[0] === 18 && !!called(el, "font_bold")],
  ["a control that is off", (el) => [0.45, 0.5].includes(called(el, "opacity")?.[0])], // 0.45: a switch, the Start from box
];
const exempt = (el, text) => EXEMPT.some(([, is]) => is(el, text));

const kids = (el) => {
  if (el.fake.tag === "vlist") return el.fake.args[4]({ start: 0, end: el.fake.args[1] });
  return el.fake.calls.filter(([k]) => k === "child" || k === "children" || k === "trigger" || (k === "content" && called(el, "open")?.[0]))
    .flatMap(([, ...a]) => a.flat());
};

/** What is too faint in `tree`, drawn on the theme's `page` colour: [sentence, …]. */
export function faint(tree, colors, page = "background") {
  const found = [];
  // `seen`: the opacity of the faintest frame, for what pulses and all inside it.
  const walk = (el, behind, ink, path, seen) => {
    if (exempt(el)) return;
    const id = called(el, "id")?.[0], where = id ? `${path} ${id}` : path;
    const fill = last(el, "bg")?.[0], bg = fill ? over(rgba(fill), behind) : behind;
    const color = last(el, "text_color")?.[0] ?? ink;
    const loop = last(el, "loop"), faintest = seen * (loop?.[0] === "opacity" ? loop[1].from : 1);
    const check = (front, back, least, what) => {
      const [red, green, blue, alpha] = rgba(front), r = ratio(over([red, green, blue, alpha * faintest], back), back);
      if (r < least) found.push(`${what} in${where}: ${r.toFixed(2)}, under ${least}`);
    };
    if (fill === colors.blocked && bg.join() !== behind.join()) check(fill, behind, 3, "a filled mark or panel");
    // A field's text is the host's to draw: its ink on its fill.
    if (el.fake.tag === "input") check(color, bg, 4.5, "the text of a field");
    if (last(el, "h")?.[0] === 4) {
      const shape = fill ?? last(el, "border_color")?.[0];
      if (shape) check(shape, behind, 3, "a bar");
    }
    for (const kid of kids(el)) {
      if (kid?.fake) walk(kid, bg, color, where, faintest);
      else if (typeof kid === "string" && kid && !exempt(el, kid)) {
        if (!color) found.push(`"${kid}" in${where} has no colour`);
        else check(color, bg, MARKS.includes(kid) ? 3 : 4.5, `"${kid.slice(0, 40)}"`);
      }
    }
  };
  walk(tree, rgba(colors[page]), undefined, "", 1);
  return found;
}
