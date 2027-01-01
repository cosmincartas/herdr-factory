// Runbooks: <repo>/skills/runbooks/<name>.md, a header and one "## <stage>" section per stage. That folder is also
// a skill, so the runbooks can be followed without the Factory. What only the Factory needs is beside the helper, in
// brief/: common.md holds the rules every run gets, before the runbook; flow.md those of a runbook with a flow, whose
// brief has only its first stage's text; gates.md those of a run with an approval gate.
// An approval gate is a block that ends its stage's section, part of the text only when it is switched on:
//   <!-- gate <id>: <Title> -> <file>.md -->
//   …what the orchestrator is told…
//   <!-- /gate -->

import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFlow } from "./flow.ts";
import type { Flow } from "./flow.ts";
import type { Gate } from "./gates.ts";

// Both in the checkout the helper is in, never an installed copy of the skill. The checkout is three folders above
// mods/runs/helper/, and four above dist/mods/runs/helper/, where the build writes this file.
const built = import.meta.url.endsWith("/dist/mods/runs/helper/runbooks.mjs") && !existsSync(new URL("../../../skills/runbooks/", import.meta.url));
export const FOLDER = fileURLToPath(new URL((built ? "../../../../" : "../../../") + "skills/runbooks/", import.meta.url));
export const RULES = fileURLToPath(new URL("../brief/", import.meta.url));
/** What a runbook's text can name, each as `{{key}}`. */
type Named = Record<string, string | null | undefined>;

const list = (s: string | undefined) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

const BLOCK = /^<!-- gate ([a-z0-9-]+): (.+?) -> ([a-z0-9][a-z0-9-]*\.md) -->\n([\s\S]*?)^<!-- \/gate -->$/gm;
const SPACED = new RegExp("\\s*" + BLOCK.source, "gm"); // a block and the blank lines before it
const RESERVED = ["brief.md", "issue.md", "goal.md", "report.md"]; // files of a run that aren't a gate's document

/** The blocks of a runbook's text → [{ id, title, stage, file }]. Throws what is wrong: a typo never loses a gate. */
function gateBlocks(body: string): Gate[] {
  const gates = [...body.matchAll(BLOCK)].map((m) => {
    const [all, id, title, file, text] = m, stage = [...body.slice(0, m.index).matchAll(/^## (.+)$/gm)].pop()?.[1].trim();
    const bad: (why: string) => never = (why) => { throw new Error(`gate ${id}: ${why}`); };
    if (!stage) bad("it is before the first stage");
    if ([...title].length > 40) bad("its title has at most 40 characters");
    if (RESERVED.includes(file)) bad(`${file} can't be its document`);
    if (!text.trim()) bad("it has no text");
    if (/^(## |<!-- gate)/m.test(text)) bad("its text has a ## or a gate line");
    if (!/^(?:[ \t]*\n)*(?:## |$)/.test(body.slice(m.index + all.length))) bad("it must end its stage");
    return { id, title, stage, file };
  });
  if (new Set(gates.map((g) => g.id)).size < gates.length) throw new Error("two gates have the same id");
  const odd = /^<!--\s*\/?\s*gate\b.*$/m.exec(body.replace(BLOCK, ""));
  if (odd) throw new Error(`not a gate block: ${odd[0]}`);
  return gates;
}

const split = (body: string, stages: string[]) => { const texts = body.split(/^## .+$/m).slice(1); return Object.fromEntries(stages.map((s, i) => [s, texts[i].trim()])); };

/**
 * Text → { name, title, description, match, branch, bare, stages, sections, default, body, gates, render }. Throws what is
 * wrong with it. `bare`: a project can start it without an issue. `sections` and `body` are without any gate; `render(on)` is the body with those of the ids in `on`.
 */
export function parseRunbook(text: string) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n/g, "\n"));
  if (!m) throw new Error("no --- header");
  const head = Object.fromEntries(m[1].split("\n").filter((l) => l.includes(":")).map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()]));
  const stages = list(head.stages);
  if (!/^[a-z0-9-]+$/.test(head.name ?? "")) throw new Error('"name" must be a-z, 0-9 and -');
  if (!stages.length || stages.some((s) => !/^[a-z0-9-]+$/.test(s))) throw new Error('"stages" must list names of a-z, 0-9 and -');
  const branch = head.branch || "feat"; // what a new branch starts with, before the /
  if (!/^[a-z0-9][a-z0-9-]*$/.test(branch)) throw new Error('"branch" must be a-z, 0-9 and -, without a /');
  if (head.issue !== undefined && head.issue !== "optional") throw new Error('"issue" can only be optional');
  const titles = [...m[2].matchAll(/^## (.+)$/gm)].map((x) => x[1].trim());
  if (titles.join() !== stages.join()) throw new Error(`"stages" (${stages.join(", ")}) must match the ## sections in order (${titles.join(", ")})`);
  const flow = parseFlow(head, stages, m[1]);
  const gates = gateBlocks(m[2]);
  const render = (on: string[] = []) => m[2].replace(SPACED, (_all, id: string, _title: string, _file: string, text: string) => (on.includes(id) ? "\n\n" + text.trim() : "")).trim();
  const body = render();
  return { name: head.name, title: head.title || head.name, description: head.description ?? "", match: list(head.match).map((w) => w.toLowerCase()), branch, bare: head.issue === "optional", stages, sections: split(body, stages), default: head.default === "true", body, gates, render, flow };
}

export type Runbook = ReturnType<typeof parseRunbook> & { error?: undefined };
type Broken = { name: string; error: string } & { [Key in Exclude<keyof Runbook, "name" | "error">]?: undefined };

export const usable = (r: Runbook | Broken): r is Runbook => !r.error;

/** Every runbook; one that can't be read has { name, error } instead. */
export async function loadRunbooks(folder = FOLDER): Promise<(Runbook | Broken)[]> {
  const files = (await readdir(folder)).filter((f) => f.endsWith(".md") && !["SKILL.md", "README.md"].includes(f)).sort();
  return Promise.all(files.map(async (f) => {
    const name = f.slice(0, -3);
    try {
      const r = parseRunbook(await readFile(join(folder, f), "utf8"));
      if (r.name !== name) throw new Error(`"name" must be ${name}, like the file`);
      return r;
    } catch (e) { return { name, error: (e as Error).message }; }
  }));
}

/** The runbook that fits an issue best: its type and labels say more than words in its title. */
export function suggest(issue: { title?: string; type?: string | null; labels?: string[] }, runbooks: (Runbook | Broken)[]): string | null {
  const good = runbooks.filter(usable);
  const words = (s: string | null | undefined) => (s ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u);
  const tags = new Set([issue.type, ...(issue.labels ?? [])].flatMap(words)), title = new Set(words(issue.title));
  const score = (r: Runbook) => r.match.reduce((n, w) => n + (tags.has(w) ? 3 : 0) + (title.has(w) ? 1 : 0), 0);
  const best = good.map((r): [number, Runbook] => [score(r), r]).sort((a, b) => b[0] - a[0])[0];
  return (best?.[0] ? best[1] : good.find((r) => r.default) ?? good[0])?.name ?? null;
}

const fill = (text: string, facts: Named) => text.replace(/\{\{(\w+)\}\}/g, (_all, k: string) => {
  if (facts[k] == null) throw new Error(`the runbook uses {{${k}}}, which doesn't exist`);
  return facts[k];
});

/** The stages of a runbook with a flow by name, and the text of the first: `progress` gives the others as they unlock. */
function firstOnly({ body, stages, gates, render }: Runbook, flow: Flow, on: string[]) {
  const first = stages[0], intro = body.split(/^## .+$/m)[0].trim();
  const gated = gates.filter((g) => on.includes(g.id)).map((g) => g.stage); // a stage with its gate on can't be skipped
  const listed = stages.map((s) => `- \`${s}\`${flow.optional.includes(s) && !gated.includes(s) ? " (optional)" : ""}${flow.needs[s].length ? `, after ${flow.needs[s].join(" and ")}` : ""}`);
  return [intro, `Its stages, in order, each after those that have to be done or skipped before it:\n\n${listed.join("\n")}`,
    `## ${first}\n\n${split(render(on), stages)[first]}`].filter(Boolean).join("\n\n");
}

/** `on`: the ids of the run's gates. Without one, the text is the same as if there were no gates. */
export async function brief(runbook: Runbook, facts: Named, on: string[] = []) {
  const read = (file: string) => readFile(join(RULES, file), "utf8");
  const rules = on.length ? "\n" + (await read("gates.md")) : "";
  const order = runbook.flow ? await read("flow.md") : "";
  const text = runbook.flow ? firstOnly(runbook, runbook.flow, on) : on.length ? runbook.render(on) : runbook.body;
  return fill((await read("common.md")) + `${order}# Runbook: ${runbook.title}\n\n${text}\n${rules}`, facts);
}

/** What the runbook says per stage: { stage: text }. */
export const stageTexts = (runbook: Runbook, facts: Named, on: string[] = []): Record<string, string> =>
  Object.fromEntries(Object.entries(on.length ? split(runbook.render(on), runbook.stages) : runbook.sections).map(([s, text]) => [s, fill(text, facts)]));
