// The parts of the pane in views/ know nothing of the pane: they don't import main.ts or name its class, and main.ts
// hands none of them itself. A search of the text, so an instance passed some other way is a matter for review.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parseSync } from "rolldown/utils";

const mod = new URL("../", import.meta.url), main = new URL("main.ts", mod);
const views = readdirSync(new URL("views/", mod), { recursive: true }).filter((f) => f.endsWith(".ts")).map((f) => new URL(`views/${f}`, mod));
const code = (file) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "$1");

test("no view imports main.ts or names its class", () => {
  assert.ok(views.length, "there are views to look at");
  for (const file of views) {
    const text = code(file);
    for (const [, spec] of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.[^"']*)["']/g)) {
      assert.notEqual(new URL(spec, file).pathname.replace(/(\.[jt]s)?$/, ".ts"), main.pathname, `${file.pathname} imports ${spec}`);
    }
    assert.doesNotMatch(text, /\bAcpView\b/, `${file.pathname} names the pane`);
  }
});

test("main.ts hands no part itself", () => {
  const text = code(main);
  // The names main.ts calls them by: `import { Composer as Box }` is `new Box(`.
  const parts = parseSync("main.ts", readFileSync(main, "utf8")).program.body
    .filter((n) => n.type === "ImportDeclaration" && n.source.value.startsWith("./views/"))
    .flatMap((n) => n.specifiers.map((s) => s.local.name));
  const built = [...text.matchAll(/\bnew (\w+)\(/g)].filter((m) => parts.includes(m[1]));
  assert.ok(built.length, "main.ts builds the parts");
  for (const m of built) {
    let end = m.index + m[0].length;
    for (let open = 1; open && end < text.length; end++) open += text[end] === "(" ? 1 : text[end] === ")" ? -1 : 0;
    const call = text.slice(m.index, end);
    // `this.x` is one thing of the pane's; a `this` with no member is all of it.
    assert.doesNotMatch(call, /\bthis\b(?!\s*\??\.)/, call);
  }
});
