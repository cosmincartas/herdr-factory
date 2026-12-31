// Atlassian Document Format (Jira Cloud descriptions) → Markdown.
// Unknown nodes keep their text, so nothing written in the issue is lost.

const mark = (text, marks = []) => {
  let s = text;
  const has = (type) => marks.find((m) => m.type === type);
  if (has("code")) s = "`" + s + "`";
  if (has("strong")) s = `**${s}**`;
  if (has("em")) s = `*${s}*`;
  if (has("strike")) s = `~~${s}~~`;
  const link = has("link")?.attrs?.href;
  return link ? `[${s}](${link})` : s;
};

const inline = (nodes = []) => nodes.map((n) => {
  switch (n.type) {
    case "text": return mark(n.text ?? "", n.marks);
    case "hardBreak": return "  \n";
    case "mention": return n.attrs?.text ?? "@someone";
    case "emoji": return n.attrs?.text ?? n.attrs?.shortName ?? "";
    case "status": return n.attrs?.text ?? "";
    case "date": return n.attrs?.timestamp ? new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10) : "";
    case "inlineCard": return n.attrs?.url ?? "";
    default: return n.content ? inline(n.content) : "";
  }
}).join("");

const indent = (text, first, rest) => text.split("\n").map((l, i) => (i ? (l ? rest + l : l) : first + l)).join("\n");
const quote = (text) => text.split("\n").map((l) => (l ? "> " + l : ">")).join("\n");

function item(node, bullet) {
  // A task item holds inline nodes; a list item holds blocks.
  const text = node.type === "taskItem" ? inline(node.content) : blocks(node.content, "\n");
  return indent(text, bullet, " ".repeat(bullet.length));
}

function table(node) {
  const rows = (node.content ?? []).map((r) => (r.content ?? []).map((c) => blocks(c.content, " ").replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")));
  if (!rows.length) return "";
  const line = (cells) => "| " + cells.join(" | ") + " |";
  return [line(rows[0]), line(rows[0].map(() => "---")), ...rows.slice(1).map(line)].join("\n");
}

function block(n) {
  switch (n.type) {
    case "paragraph": return inline(n.content);
    case "heading": return "#".repeat(n.attrs?.level ?? 2) + " " + inline(n.content);
    case "bulletList": return (n.content ?? []).map((x) => item(x, "- ")).join("\n");
    case "orderedList": return (n.content ?? []).map((x, i) => item(x, (n.attrs?.order ?? 1) + i + ". ")).join("\n");
    case "taskList": return (n.content ?? []).map((x) => (x.type === "taskList" ? indent(block(x), "  ", "  ") : item(x, x.attrs?.state === "DONE" ? "- [x] " : "- [ ] "))).join("\n");
    case "codeBlock": return "```" + (n.attrs?.language ?? "") + "\n" + (n.content ?? []).map((x) => x.text ?? "").join("") + "\n```";
    case "blockquote": case "panel": return quote(blocks(n.content));
    case "rule": return "---";
    case "table": return table(n);
    case "mediaSingle": case "mediaGroup": return "*[attachment]*";
    case "blockCard": case "embedCard": return n.attrs?.url ?? "";
    case "expand": case "nestedExpand": return [n.attrs?.title && `**${n.attrs.title}**`, blocks(n.content)].filter(Boolean).join("\n\n");
    default: return n.content ? (n.content.some((c) => c.type === "text") ? inline(n.content) : blocks(n.content)) : n.text ?? "";
  }
}

const blocks = (nodes = [], gap = "\n\n") => nodes.map(block).filter(Boolean).join(gap);

export function adfToMarkdown(doc) {
  if (!doc) return "";
  return typeof doc === "string" ? doc : blocks(doc.content);
}
