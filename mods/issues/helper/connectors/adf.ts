// Atlassian Document Format (Jira Cloud descriptions) → Markdown.
// Unknown nodes keep their text, so nothing written in the issue is lost.

import { fields, list, number, required, text, word } from "./shared.ts";
import type { Fields } from "./shared.ts";

const mark = (value: string, marks: unknown = []) => {
  let s = value;
  const has = (type: string) => list(marks).find((m) => required(m).type === type);
  if (has("code")) s = "`" + s + "`";
  if (has("strong")) s = `**${s}**`;
  if (has("em")) s = `*${s}*`;
  if (has("strike")) s = `~~${s}~~`;
  const link = text(fields(fields(has("link")).attrs).href);
  return link ? `[${s}](${link})` : s;
};

const inline = (nodes: unknown = []): string => list(nodes).map(required).map((n) => {
  const attrs = fields(n.attrs);
  switch (n.type) {
    case "text": return mark(word(n.text), n.marks);
    case "hardBreak": return "  \n";
    case "mention": return text(attrs.text) ?? "@someone";
    case "emoji": return text(attrs.text) ?? word(attrs.shortName);
    case "status": return word(attrs.text);
    case "date": return attrs.timestamp ? new Date(Number(attrs.timestamp)).toISOString().slice(0, 10) : "";
    case "inlineCard": return word(attrs.url);
    default: return n.content ? inline(n.content) : "";
  }
}).join("");

const indent = (value: string, first: string, rest: string) => value.split("\n").map((l, i) => (i ? (l ? rest + l : l) : first + l)).join("\n");
const quote = (value: string) => value.split("\n").map((l) => (l ? "> " + l : ">")).join("\n");

function item(node: Fields, bullet: string) {
  // A task item holds inline nodes; a list item holds blocks.
  const value = node.type === "taskItem" ? inline(node.content) : blocks(node.content, "\n");
  return indent(value, bullet, " ".repeat(bullet.length));
}

/** The nodes a node holds, if it holds any. */
const inside = (node: Fields) => list(node.content ?? []).map(required);

function table(node: Fields) {
  const rows = inside(node).map((r) => inside(r).map((c) => blocks(c.content, " ").replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")));
  if (!rows.length) return "";
  const line = (cells: string[]) => "| " + cells.join(" | ") + " |";
  return [line(rows[0]), line(rows[0].map(() => "---")), ...rows.slice(1).map(line)].join("\n");
}

function block(n: Fields): string {
  const attrs = fields(n.attrs);
  switch (n.type) {
    case "paragraph": return inline(n.content);
    case "heading": return "#".repeat(number(attrs.level) ?? 2) + " " + inline(n.content);
    case "bulletList": return inside(n).map((x) => item(x, "- ")).join("\n");
    case "orderedList": return inside(n).map((x, i) => item(x, (number(attrs.order) ?? 1) + i + ". ")).join("\n");
    case "taskList": return inside(n).map((x) => (x.type === "taskList" ? indent(block(x), "  ", "  ") : item(x, fields(x.attrs).state === "DONE" ? "- [x] " : "- [ ] "))).join("\n");
    case "codeBlock": return "```" + word(attrs.language) + "\n" + inside(n).map((x) => word(x.text)).join("") + "\n```";
    case "blockquote": case "panel": return quote(blocks(n.content));
    case "rule": return "---";
    case "table": return table(n);
    case "mediaSingle": case "mediaGroup": return "*[attachment]*";
    case "blockCard": case "embedCard": return word(attrs.url);
    case "expand": case "nestedExpand": return [attrs.title && `**${word(attrs.title)}**`, blocks(n.content)].filter(Boolean).join("\n\n");
    default: return n.content ? (list(n.content).some((c) => required(c).type === "text") ? inline(n.content) : blocks(n.content)) : word(n.text);
  }
}

const blocks = (nodes: unknown = [], gap = "\n\n"): string => list(nodes).map(required).map(block).filter(Boolean).join(gap);

export function adfToMarkdown(doc: unknown): string {
  if (!doc) return "";
  return typeof doc === "string" ? doc : blocks(fields(doc).content);
}
