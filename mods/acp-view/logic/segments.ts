// Splits Markdown into what TextView draws (Markdown), what it can't
// (```mermaid blocks, image references) so the view can show those as pictures,
// ```html blocks, which the view draws as HTML text, and other fenced blocks
// ("code"), which it colors.

// Fenced blocks with a segment kind of their own, by info string.
const OWN = new Set(["mermaid", "html"]);

const IMG = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

export function segments(text) {
  const out = [];
  let md = [];
  // After a block inside a list item, the item's other lines lose its indent
  // too (on their own, they would read as something else) and carry it instead.
  let indent = 0;
  const flush = () => {
    const from = out.length;
    if (md.length) splitImages(md.join("\n"), out);
    if (indent) for (const s of out.slice(from)) s.indent = indent;
    md = [];
  };
  let block = null;
  for (const raw of text.split("\n")) {
    if (block) {
      const tl = raw.trim();
      if (tl.length >= block.marker.length && [...tl].every((ch) => ch === block.marker[0])) {
        out.push(segment(block, true));
        block = null;
      } else block.lines.push(dedent(raw, block.indent));
      continue;
    }
    if (indent && raw.trim() && !raw.startsWith(" ")) { flush(); indent = 0; }
    const line = dedent(raw, indent);
    const m = /^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/.exec(line);
    if (!m) { md.push(line); continue; }
    flush();
    indent += m[1].length;
    block = { marker: m[2], lang: m[3].toLowerCase(), indent, lines: [] };
  }
  if (block) out.push(segment(block, false));
  flush();
  return out;
}

function segment({ lang, indent, lines }, closed) {
  if (OWN.has(lang)) return { kind: lang, src: lines.join("\n").trim(), closed };
  return { kind: "code", lang, indent, src: lines.join("\n").replace(/\s+$/, ""), closed };
}

// Up to n leading spaces off a line.
const dedent = (line, n) => (n ? line.slice(Math.min(n, line.length - line.trimStart().length)) : line);

// Text as a fenced block, whatever backticks it has in it.
export function fence(lang, src) {
  const longest = Math.max(2, ...(src.match(/`+/g) ?? []).map((r) => r.length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${lang}\n${src}\n${ticks}`;
}

// Runs of added ("+") and removed ("-") lines in a diff, as offsets into it.
export function diffRanges(text) {
  const out = [];
  let at = 0;
  for (const line of text.split("\n")) {
    const sign = line[0];
    const end = at + line.length;
    if (sign === "+" || sign === "-") {
      const last = out.at(-1);
      if (last?.sign === sign && last.end === at - 1) last.end = end;
      else out.push({ sign, start: at, end });
    }
    at = end + 1;
  }
  return out;
}

// The editor's name for a block's language. It has no TypeScript: JavaScript's
// colors are right for most of it.
const LANGUAGES = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "javascript", tsx: "javascript", typescript: "javascript",
  sh: "bash", shell: "bash", zsh: "bash", console: "bash",
  py: "python", rs: "rust", yml: "yaml", jsonc: "json", json5: "json", md: "markdown",
};
export const editorLanguage = (lang) => (Object.hasOwn(LANGUAGES, lang) ? LANGUAGES[lang] : lang || "text");

// Images outside code: split the Markdown around them.
function splitImages(text, out) {
  let fence = null;
  let buf = [];
  const push = () => {
    const s = buf.join("\n");
    if (s.trim()) out.push({ kind: "md", text: s });
    buf = [];
  };
  for (const line of text.split("\n")) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      buf.push(line);
      if (f && line.trim().startsWith(fence)) fence = null;
      continue;
    }
    if (f) { fence = f[1]; buf.push(line); continue; }
    IMG.lastIndex = 0;
    if (!IMG.test(line)) { buf.push(line); continue; }
    IMG.lastIndex = 0;
    let at = 0, m;
    while ((m = IMG.exec(line))) {
      const before = line.slice(at, m.index);
      if (before.trim()) buf.push(before);
      push();
      out.push({ kind: "img", alt: m[1], src: m[2] });
      at = m.index + m[0].length;
    }
    const rest = line.slice(at);
    if (rest.trim()) buf.push(rest);
  }
  push();
}

// FNV-1a, for asset keys.
export function hashKey(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + s.length.toString(36);
}
