// Runbooks: <repo>/runbooks/<name>.md, a header and one "## <stage>" section per stage.
// common.md holds the rules every run gets, before the runbook.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const FOLDER = fileURLToPath(new URL("../../../runbooks/", import.meta.url));
const list = (s) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

/** Text → { name, title, description, match, branch, stages, sections, default, body }. Throws what is wrong with it. */
export function parseRunbook(text) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n/g, "\n"));
  if (!m) throw new Error("no --- header");
  const head = Object.fromEntries(m[1].split("\n").filter((l) => l.includes(":")).map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()]));
  const stages = list(head.stages);
  if (!/^[a-z0-9-]+$/.test(head.name ?? "")) throw new Error('"name" must be a-z, 0-9 and -');
  if (!stages.length || stages.some((s) => !/^[a-z0-9-]+$/.test(s))) throw new Error('"stages" must list names of a-z, 0-9 and -');
  const branch = head.branch || "feat"; // what a new branch starts with, before the /
  if (!/^[a-z0-9][a-z0-9-]*$/.test(branch)) throw new Error('"branch" must be a-z, 0-9 and -, without a /');
  const titles = [...m[2].matchAll(/^## (.+)$/gm)].map((x) => x[1].trim());
  if (titles.join() !== stages.join()) throw new Error(`"stages" (${stages.join(", ")}) must match the ## sections in order (${titles.join(", ")})`);
  const texts = m[2].split(/^## .+$/m).slice(1), sections = Object.fromEntries(stages.map((s, i) => [s, texts[i].trim()]));
  return { name: head.name, title: head.title || head.name, description: head.description ?? "", match: list(head.match).map((w) => w.toLowerCase()), branch, stages, sections, default: head.default === "true", body: m[2].trim() };
}

/** Every runbook; one that can't be read has { name, error } instead. */
export async function loadRunbooks(folder = FOLDER) {
  const files = (await readdir(folder)).filter((f) => f.endsWith(".md") && !["common.md", "README.md"].includes(f)).sort();
  return Promise.all(files.map(async (f) => {
    const name = f.slice(0, -3);
    try {
      const r = parseRunbook(await readFile(join(folder, f), "utf8"));
      if (r.name !== name) throw new Error(`"name" must be ${name}, like the file`);
      return r;
    } catch (e) { return { name, error: e.message }; }
  }));
}

/** The runbook that fits an issue best: its type and labels say more than words in its title. */
export function suggest(issue, runbooks) {
  const good = runbooks.filter((r) => !r.error);
  const words = (s) => (s ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u);
  const tags = new Set([issue.type, ...(issue.labels ?? [])].flatMap(words)), title = new Set(words(issue.title));
  const score = (r) => r.match.reduce((n, w) => n + (tags.has(w) ? 3 : 0) + (title.has(w) ? 1 : 0), 0);
  const best = good.map((r) => [score(r), r]).sort((a, b) => b[0] - a[0])[0];
  return (best?.[0] ? best[1] : good.find((r) => r.default) ?? good[0])?.name ?? null;
}

const fill = (text, facts) => text.replace(/\{\{(\w+)\}\}/g, (_all, k) => {
  if (facts[k] == null) throw new Error(`the runbook uses {{${k}}}, which doesn't exist`);
  return facts[k];
});

export async function brief(runbook, facts, folder = FOLDER) {
  return fill((await readFile(join(folder, "common.md"), "utf8")) + `# Runbook: ${runbook.title}\n\n${runbook.body}\n`, facts);
}

/** What the runbook says per stage: { stage: text }. */
export const stageTexts = (runbook, facts) => Object.fromEntries(Object.entries(runbook.sections).map(([s, text]) => [s, fill(text, facts)]));
