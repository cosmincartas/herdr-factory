#!/usr/bin/env node
// Factory runs: an issue or a person's goal, a runbook, a worktree and an orchestrator that works through them.
//
//   node runs.mjs options --issue <key> --root <folder>           what a start on an issue of a project with that root workspace would use (JSON)
//   node runs.mjs start --issue <key> --runbook <name> --root <folder> --branch <name> --folder <folder> [--again]   --branch, --folder: the ones shown
//   node runs.mjs options|start --runbook <name> --root <folder> …              the same without an issue, for a runbook whose header has `issue: optional`
//   node runs.mjs options --worktree <folder> [--space <id>] [--goal <text>]     the same for a goal in the person's own checkout
//   node runs.mjs start --worktree <folder> --space <id> --existing draft|keep [--runbook <name>] [--on-default] --goal <text>
//                                                                 only without uncommitted changes; --on-default: also on the default branch
//   node runs.mjs start … --no-view                               opens no viewer: the answer's `viewer` has what opens one (another machine asks)
//   node runs.mjs viewer <run>                                    the same for a run that goes: { folder, argv } (JSON)
//   node runs.mjs list [--unless <stamp>]                         the newest runs (JSON), without reports or diffs; { same: true } when they still have that stamp
//   node runs.mjs diff <run>                                      the size of its changes (JSON)
//   node runs.mjs stages <run>                                    what its runbook says per stage (JSON)
//   node runs.mjs texts <run>                                     each stage's text in full and their textHash, as `list` has it (JSON)
//   node runs.mjs instructions <run>                              the same as text, of the stages that are open now
//   node runs.mjs stage <run> <stage> working|done|skipped|failed [text]
//                              with a flow also [--result agents/<name>/<file>]… [--exception <question id>]
//   node runs.mjs note <run> <text>
//   node runs.mjs finish <run> done|needs-you|failed [text] [--option <answer>]…   (options: needs-you only, 1 to 4)
//   node runs.mjs show <run> [--space <id>]                       opens a viewer of the orchestrator's terminal
//   node runs.mjs reap <run>                                      ends the orchestrator of a run that is over and not shown
//   node runs.mjs answer <run> <option's index> --asked <at>      sends the person's answer to the orchestrator
//   node runs.mjs question-answer <run> <text>                    an answer the person gave in the terminal
//   node runs.mjs stop <run>                                      ends its agents, keeps its files
//   node runs.mjs gates                                           the approval gates and which are on (JSON)
//   node runs.mjs gates set <runbook> <gate> on|off               switches one, then the same JSON
//   node runs.mjs gate <run> <gate> [text]                        the orchestrator stops at a gate with its document
//   node runs.mjs gate-answer <run> <gate> approved|comment [text]   an answer the person gave in the terminal
//   node runs.mjs review <run> <gate>-<n> approve                 sends the person's approval to the orchestrator
//   node runs.mjs review <run> <gate>-<n> comment --text <comment>   or their comment
//   node runs.mjs reviews <run>                                   all its reviews and their answers; `list` has only the last ones (JSON)
//
// A run is a folder in ~/.local/state/herdr-factory/runs/: run.json (never changes), events.jsonl
// (append-only, the state is read from it), issue.md or goal.md, brief.md, report.md and agents/. With
// approval gates also reviews/: each document as it was shown (<gate>-<random>.md, named by its event) and each
// answer (<gate>-<n>.answer.md, one given in the terminal <gate>-<n>.terminal-<random>.answer.md). `check`, a
// script for check.mjs, puts what its commands printed into checks/.
//
// A run whose run.json has a `flow` (from its runbook's header) accepts a move only as flow.ts judges it: a
// stage, a gate and `finish done` are judged and written while events.lock is held.

import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gateSettings, setGate } from "./gates.ts";
import { questionId } from "./flow.ts";
import { loadRunbooks } from "./runbooks.ts";
import type { FarList, GateSettings, ProjectOptions, Run, RunDiff, RunReviews, Started } from "../../../shared/runs/contract.ts";
import { folder, instructions, known, listRuns, paths, report, runDiff, runReviews, runStages, runTexts } from "./state.ts";
import { checkWords, handOptions, projectOptions, reap, show, start, stop, viewer } from "./lifecycle.ts";
import type { Wanted } from "./lifecycle.ts";
import { answer, questionAnswer } from "./answers.ts";
import { gate, gateAnswer, review } from "./reviews.ts";

/** The words after `finish <run> <state>` → { text, options }. Without --option every word is text, as it always was. */
export function finishWords(words: string[]) {
  const text: string[] = [], options: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "--") { text.push(...words.slice(i + 1)); break; }
    if (w === "--option") {
      if (++i === words.length) throw new Error("--option needs a text");
      options.push(words[i]);
    } else if (w.startsWith("--option=")) options.push(w.slice("--option=".length));
    else text.push(w);
  }
  const escaped = words.includes("--") && words.slice(words.indexOf("--")).some((w) => /^--option(=|$)/.test(w));
  return { text: (options.length || escaped ? text : words).filter(Boolean).join(" "), options };
}

/** The words after `stage <run> <stage> <state>` of a run with a flow → { text, results, exception }. */
export function stageWords(words: string[]) {
  const text: string[] = [], results: string[] = [], exceptions: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "--") { text.push(...words.slice(i + 1)); break; }
    const [, name, given] = /^--(result|exception)(?:=([\s\S]*))?$/.exec(w) ?? [];
    if (!name) { text.push(w); continue; }
    const value = given ?? words[++i];
    if (!value) throw new Error(`--${name} needs ${name === "result" ? "a file" : "a question id"}`);
    (name === "result" ? results : exceptions).push(value);
  }
  if (exceptions.length > 1) throw new Error("a move takes one --exception");
  return { text: text.filter(Boolean).join(" "), results, exception: exceptions[0] };
}

type Value = Exclude<keyof Wanted, "again" | "onDefault" | "noView">;
const VALUES: Record<string, Value> = { "--issue": "key", "--runbook": "runbook", "--goal": "goal", "--worktree": "worktree", "--space": "space", "--existing": "existing", "--root": "root", "--branch": "branch", "--folder": "folder", "--base": "base" };
const SWITCHES: Record<string, "again" | "onDefault" | "noView"> = { "--again": "again", "--on-default": "onDefault", "--no-view": "noView" };

/** The words after `options` and `start`, from left to right: a value belongs to the option before it, also when it looks like one. */
export function startWords(words: string[]) {
  const out: Wanted = {};
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (Object.hasOwn(SWITCHES, w)) { out[SWITCHES[w]] = true; continue; }
    if (!Object.hasOwn(VALUES, w)) throw new Error(`there is no option "${w}"`);
    if (++i === words.length) throw new Error(w + " needs a value");
    out[VALUES[w]] = words[i];
  }
  return out;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (k: string) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : undefined; };
  const print = (x: unknown) => process.stdout.write(JSON.stringify(x) + "\n");
  const [id, a, b, ...more] = rest;
  switch (command) {
    case "options": {
      const wanted = startWords(rest);
      checkWords(wanted);
      return print(wanted.worktree ? await handOptions({ ...wanted, goal: wanted.goal ?? "" }) : (await projectOptions(wanted)) satisfies Omit<ProjectOptions, "runbooks">); // its runbooks: OfferedRunbook says more than offer() is typed as
    }
    case "start": return print((await start(startWords(rest))) satisfies Started);
    case "list": {
      const runs = await listRuns(), stamp = createHash("sha256").update(JSON.stringify(runs)).digest("hex").slice(0, 16);
      if (!rest.includes("--unless")) return print({ runs } satisfies { runs: Run[] });
      return print((flag("--unless") === stamp ? { same: true } : { stamp, runs }) satisfies FarList);
    }
    case "diff": return print({ diff: await runDiff(id) } satisfies RunDiff);
    case "stages": return print({ stages: await runStages(id) });
    case "instructions": return process.stdout.write((await instructions(id)) + "\n");
    case "reviews": return print({ reviews: await runReviews(id) } satisfies RunReviews);
    case "texts": return print(await runTexts(id));
    case "stage": {
      // Only a run with a flow has options among its words: without one every word is text, as it was.
      const { flow } = await known(folder(paths(), id), id);
      const { reply } = await report(id, { type: "stage", stage: a, state: b, ...(flow ? stageWords(more) : { text: more.join(" ") }) });
      if (reply) process.stdout.write(reply + "\n");
      return;
    }
    case "note": return report(id, { type: "note", text: rest.slice(1).join(" ") });
    case "finish": {
      const { at, options: choices, reply } = await report(id, { type: "finish", state: a, ...finishWords(rest.slice(2)) });
      if (reply) return process.stdout.write(reply + "\n");
      const asked = a === "needs-you" && questionId(at);
      const button = choices && `A button answer arrives as "Answer to question ${asked}…".`;
      const here = asked && (await known(folder(paths(), id), id)).flow && "If the person answers here, record it before you go on: question-answer '<their words>'.";
      if (button || here) process.stdout.write([`Question ${asked} recorded.`, button, here].filter(Boolean).join(" ") + "\n");
      return;
    }
    case "answer": return answer(id, { asked: Number(flag("--asked")), option: /^\d+$/.test(a ?? "") ? Number(a) : null });
    case "show": return show(id, { space: flag("--space") });
    case "viewer": return print(await viewer(id));
    case "reap": return reap(id);
    case "stop": return stop(id);
    case "gates": {
      const runbooks = await loadRunbooks();
      if (id === "set") {
        const runbook = runbooks.find((r) => r.name === a);
        if (!runbook || runbook.error) throw new Error(runbook ? `runbook ${a}: ${runbook.error}` : `no runbook "${a ?? ""}"`);
        if (more[0] !== "on" && more[0] !== "off") throw new Error("usage: runs.mjs gates set <runbook> <gate> on|off");
        await setGate(runbook, b, more[0] === "on");
      } else if (id !== undefined) throw new Error("usage: runs.mjs gates [set <runbook> <gate> on|off]");
      return print((await gateSettings(runbooks)) satisfies GateSettings);
    }
    case "gate": {
      const made = await gate(id, a, [b, ...more].filter(Boolean).join(" "));
      process.stdout.write(`Review ${made} recorded. End your turn now. The answer arrives as "Factory run ${id}: review ${made} has an answer…", or the person answers here.\n`);
      return;
    }
    case "gate-answer": {
      const got = await gateAnswer(id, a, b, more.join(" "));
      process.stdout.write((got.already ? `Review ${got.review} has an answer already: ${got.answer}.` : `Review ${got.review} recorded as ${got.answer}.`) + ` Read ${got.file}.\n`);
      return;
    }
    case "question-answer": {
      const got = await questionAnswer(id, rest.slice(1).join(" "));
      const use = (await known(folder(paths(), id), id)).flow ? ` A rejected move can name it: --exception ${got.question}.` : "";
      process.stdout.write((got.already ? `Question ${got.question} has an answer already: "${got.text}".` : `Answer to question ${got.question} recorded.`) + use + "\n");
      return;
    }
    case "review": return review(id, { review: a, answer: b, text: flag("--text") });
    default: throw new Error("usage: runs.mjs options|start|list|diff|stages|instructions|reviews|texts|stage|note|finish|show|viewer|reap|answer|question-answer|stop|gates|gate|gate-answer|review (see the top of the file)");
  }
}

const isMain = () => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (process.argv[1] && isMain()) main().catch((e: Error | undefined) => { process.stderr.write((e?.message ?? String(e)) + "\n"); process.exitCode = 1; });
