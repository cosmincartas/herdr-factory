// The session's slash commands (ACP `available_commands_update`, kept in
// Transcript.commands): which fit what is typed, for the `/` panel, and where
// a text names one, to highlight it.

// The commands to offer for the composer's text, best first, or null when the
// panel has nothing to do: the text isn't `/` and a command name being typed
// (a space or a new line means the name is done and arguments follow).
export function slashMatches(commands, text) {
  const m = /^\/(\S*)$/.exec(text);
  if (!m || !commands?.length) return null;
  const q = m[1].toLowerCase();
  // Just "/": skills first, then MCP prompts, then Claude Code's own.
  const group = (c) => (q ? 0 : ["skill", "mcp", "claude"].indexOf(c.kind));
  const rank = (c) => {
    const name = c.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    // A word inside the name: `review` finds `security-review`, `docs` finds `stripe:stripe-docs`.
    if (name.split(/[-:_]/).some((w) => w.startsWith(q))) return 1;
    if (name.includes(q)) return 2;
    if ((c.description ?? "").toLowerCase().includes(q)) return 3;
    return -1;
  };
  return commands
    .map((c) => ({ c, r: rank(c) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || group(a.c) - group(b.c) || a.c.name.localeCompare(b.c.name))
    .map((x) => x.c);
}

// What the panel calls a command's kind (set by the bridge, see bridge/commands.mjs).
export const kindLabel = (c) => ({ skill: "Skill", mcp: "MCP", claude: "Claude Code" })[c.kind] ?? null;

// What choosing a command puts in the composer: its name, and a space after it
// when it takes input, so the arguments can be typed straight away.
export function completion(command) {
  return `/${command.name}${command.input ? " " : ""}`;
}

// Where a text names one of the commands (`/name`), as offsets into it. Only
// names the session has, so a path like /tmp stays plain.
export function commandRanges(commands, text) {
  const out = [];
  if (!commands?.length) return out;
  const known = (name) => commands.some((c) => c.name === name);
  for (const m of text.matchAll(/(^|[\s"'`(])\/([^\s"'`()]+)/g)) {
    // The target of a Markdown link.
    if (m[1] === "(" && text[m.index - 1] === "]") continue;
    const name = [m[2], m[2].replace(/[.,;:!?*]+$/, "")].find(known);
    if (!name) continue;
    const start = m.index + m[1].length;
    out.push({ start, end: start + 1 + name.length });
  }
  return out;
}
