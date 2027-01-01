// The parts of the panel in views/ know nothing of the explorer: they don't import main.ts or name its class, and main.ts
// builds none of them from itself. A search of the text, so an instance passed some other way is a matter for review.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const mod = new URL("../", import.meta.url), main = new URL("main.ts", mod);
const views = readdirSync(new URL("views/", mod)).filter(f => f.endsWith(".ts")).map(f => new URL(`views/${f}`, mod));

test("views: none imports main.ts or names its class", () => {
  assert.ok(views.length, "there are views to look at");
  for (const file of views) {
    const text = readFileSync(file, "utf8");
    for (const [, spec] of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.[^"']*)["']/g)) {
      assert.notEqual(new URL(spec, file).pathname.replace(/(\.[jt]s)?$/, ".ts"), main.pathname, `${file.pathname} imports ${spec}`);
    }
    // The panel's name is what a person reads in an error, not the class.
    assert.doesNotMatch(text.replaceAll('title: "Explorer"', ""), /\bExplorer\b/, `${file.pathname} names the explorer`);
  }
});

test("views: main.ts hands no part itself", () => {
  const text = readFileSync(main, "utf8").replace(/(^|\s)\/\/.*$/gm, "");
  const built = [...text.matchAll(/\bnew (?:Tree|FindFiles|Search|EditRow|RowList)\(/g)];
  assert.ok(built.length, "main.ts builds the parts");
  for (const m of built) {
    let end = m.index + m[0].length;
    for (let open = 1; open && end < text.length; end++) open += text[end] === "(" ? 1 : text[end] === ")" ? -1 : 0;
    const call = text.slice(m.index, end);
    // `this.x` is one thing of the explorer's; a `this` with no member is all of it.
    assert.doesNotMatch(call, /\bthis\b(?!\s*\??\.)/, call);
  }
});
