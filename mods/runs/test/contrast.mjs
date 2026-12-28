// Measures what a drawn tree of the fakes (fakes.mjs) shows: the contrast of every text, mark and stage
// bar against what is behind it, with the themes' real colours (themes.json).
import { readFileSync } from "node:fs";
import { called } from "./fakes.mjs";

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
  ["a control that is off", (el) => called(el, "opacity")?.[0] === 0.45],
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
  const walk = (el, behind, ink, path) => {
    if (exempt(el)) return;
    const id = called(el, "id")?.[0], where = id ? `${path} ${id}` : path;
    const fill = called(el, "bg")?.[0], bg = fill ? over(rgba(fill), behind) : behind;
    const color = called(el, "text_color")?.[0] ?? ink;
    const check = (front, back, least, what) => {
      const r = ratio(over(rgba(front), back), back);
      if (r < least) found.push(`${what} in${where}: ${r.toFixed(2)}, under ${least}`);
    };
    if (fill === colors.blocked && bg.join() !== behind.join()) check(fill, behind, 3, "a filled mark or panel");
    if (called(el, "h")?.[0] === 4) {
      const shape = fill ?? called(el, "border_color")?.[0];
      if (shape) check(shape, behind, 3, "a bar");
    }
    for (const kid of kids(el)) {
      if (kid?.fake) walk(kid, bg, color, where);
      else if (typeof kid === "string" && kid && !exempt(el, kid)) {
        if (!color) found.push(`"${kid}" in${where} has no colour`);
        else check(color, bg, MARKS.includes(kid) ? 3 : 4.5, `"${kid.slice(0, 40)}"`);
      }
    }
  };
  walk(tree, rgba(colors[page]), undefined, "");
  return found;
}
