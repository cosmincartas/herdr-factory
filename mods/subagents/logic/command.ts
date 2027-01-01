// A template's command line: the harness (program) it starts, its model and its
// effort, read and rewritten in place so every other flag stays as written.

type Harness = { label: string; base: string; model: (v: string) => string; effort: (v: string) => string; efforts: string[] };
type Kind = "model" | "effort";
type Word = { text: string; raw: string };
type Place = { kind: Kind; value: string; at: number; count: number; write: (next: string) => string };
export type ParsedCommand = { program: string; model: string | null; effort: string | null };

// What each harness starts with and how it spells its settings.
export const HARNESSES: Record<string, Harness> = {
  claude: {
    label: "Claude Code", base: "claude",
    model: (v) => "--model " + quote(v), effort: (v) => "--effort " + quote(v),
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  codex: {
    // --no-daemon: else its commands run outside hc.
    label: "Codex", base: "codex --no-daemon",
    model: (v) => "-m " + quote(v), effort: (v) => "-c " + setting("model_reasoning_effort", v),
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  pi: {
    label: "Pi", base: "pi",
    model: (v) => "--model " + quote(v), effort: (v) => "--thinking " + quote(v),
    efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  },
};

const quote = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : "'" + s.replace(/'/g, () => "'\\''") + "'");
const setting = (key: string, v: string) => (/^[\w@%+=:,./-]+$/.test(v) ? key + '="' + v + '"' : quote(key + "=" + JSON.stringify(v)));

// Splits like a shell does for plain words and quotes; no expansion.
// Each word keeps its source text (raw).
function tokens(line: string) {
  const out: Word[] = [];
  let word: string | null = null, open: string | null = null, start = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (open) {
      if (c === open) open = null;
      else if (c === "\\" && open === '"' && i + 1 < line.length) word += line[++i];
      else word += c;
      continue;
    }
    if (/\s/.test(c)) {
      if (word !== null) out.push({ text: word, raw: line.slice(start, i) });
      word = null;
      continue;
    }
    if (word === null) { word = ""; start = i; }
    if (c === '"' || c === "'") open = c;
    else if (c === "\\" && i + 1 < line.length) word += line[++i];
    else word += c;
  }
  if (word !== null) out.push({ text: word, raw: line.slice(start) });
  return out;
}

export const words = (line: string) => tokens(line).map((t) => t.text);

const FLAGS: Record<string, Kind> = { "--model": "model", "-m": "model", "--effort": "effort", "--thinking": "effort" };
const SETTINGS: Record<string, Kind> = { model: "model", model_reasoning_effort: "effort" }; // Codex: -c key=value

// The program, and each place the line sets the model or effort:
// { kind, value, at, count (words), write(value) }.
function scan(line: string | null | undefined) {
  const list = tokens(line ?? "");
  let first = 0;
  while (list[first] && (list[first].text === "env" || /^[A-Za-z_]\w*=/.test(list[first].text))) first++;
  const places: Place[] = [];
  for (let i = first + 1; i < list.length; i++) {
    const { text } = list[i];
    const eq = text.startsWith("--") ? text.indexOf("=") : -1;
    const flag = eq > 0 ? text.slice(0, eq) : text;
    const config = flag === "-c" || flag === "--config";
    if (!FLAGS[flag] && !config) continue;
    const value = eq > 0 ? text.slice(eq + 1) : list[i + 1]?.text;
    if (value === undefined) break;
    const place = { at: i, count: eq > 0 ? 1 : 2 };
    const lead = flag + (eq > 0 ? "=" : " ");
    if (config) {
      const [, key, v] = value.match(/^([^=]+)=(.*)$/) ?? [];
      if (SETTINGS[key]) places.push({ ...place, kind: SETTINGS[key], value: v.replace(/^(["'])(.*)\1$/, "$2"), write: (next) => lead + setting(key, next) });
    } else places.push({ ...place, kind: FLAGS[flag], value, write: (next) => lead + quote(next) });
    i += place.count - 1;
  }
  return { list, places, program: (list[first]?.text ?? "").split("/").pop()! };
}

export function parseCommand(line: string | null | undefined): ParsedCommand {
  const { places, program } = scan(line);
  const last = (kind: Kind) => places.filter((p) => p.kind === kind).pop()?.value || null;
  return { program, model: last("model"), effort: last("effort") };
}

// The line with this harness, model and effort (null: the harness's default).
// Another harness starts from its own plain command: flags don't carry over.
export function editCommand(line: string, { harness, model, effort }: { harness: string; model?: string | null; effort?: string | null }) {
  const same = parseCommand(line).program === harness;
  const from = same ? line : HARNESSES[harness].base;
  const now = parseCommand(from);
  const { list, places } = scan(from);
  const want = { model: model || null, effort: effort || null };
  const raw: (string | null)[] = list.map((t) => t.raw);
  let changed = false;
  for (const kind of ["model", "effort"] as const) {
    if (want[kind] === now[kind]) continue;
    changed = true;
    const mine = places.filter((p) => p.kind === kind);
    for (const p of mine) {
      raw.fill(null, p.at, p.at + p.count);
      if (want[kind]) raw[p.at] = p.write(want[kind]!);
    }
    if (!mine.length) raw.push(HARNESSES[harness][kind](want[kind]!));
  }
  return changed ? raw.filter((r) => r !== null).join(" ") : from;
}
