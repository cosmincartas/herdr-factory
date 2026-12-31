#!/usr/bin/env node
// Builds the Agent Observatory snapshot: recent Claude Code, Codex and Pi
// sessions, the hc terminal trees that link them, and the lifecycle files
// they touched. Read-only except for the output file.
// Usage: node snapshot.mjs [--days 7] [--max 60] [--out <file>]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { ROOTS, walk, parse, analyze, sh, sessionOfTerminal } from './analyze.ts';
import type { HcTerminal, TermInfo, ToolObject } from './analyze.ts';
import type { Alert, Kind, Segment, Session, Stage, Subject, Summary, ToolRow, Tree } from '../../../shared/observatory/contract.ts';

type Parsed = ReturnType<typeof parse>;
type Analysis = ReturnType<typeof analyze>;
type Call = Parsed['tools'][number];
type Term = {
  t: string; agent?: string | null; state: string; where: string; parent: string | null; c: number | null; f: number | null;
  argv: string[]; fg: TermInfo['foreground']; cwd?: string; info: TermInfo;
};

const arg = <T>(name: string, def: T) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const DAYS = Number(arg('days', 7));
const MAX = Number(arg('max', 60));
const OUT = arg('out', path.join(os.homedir(), '.local/state/herdr-observatory/summary.json'));
const since = Date.now() - DAYS * 86400e3;
const errors: string[] = [];

// ---------- terminals (hc) ----------
const terms: Record<string, Term> = {};
try {
  const ls: HcTerminal[] = JSON.parse(sh('hc', ['ls', '--all', '--json']) || '{}').terminals || [];
  for (const t of ls) {
    let info: TermInfo = {}; try { info = JSON.parse(sh('hc', ['get', t.address, '--json']) || '{}'); } catch {}
    terms[t.address] = { t: t.address, agent: t.agent, state: t.state, where: t.where, parent: info.parent ?? null,
      c: info.created_ms ?? null, f: info.finished_ms ?? null, argv: info.argv || [], fg: info.foreground || null, cwd: info.cwd, info };
  }
} catch (e) { errors.push('hc: ' + (e as Error).message); }
const kids: Record<string, string[]> = {};
for (const t of Object.values(terms)) if (t.parent) (kids[t.parent] ||= []).push(t.t);

// terminal -> session file (exact for Claude, inferred for Codex/Pi)
const termOfFile: Record<string, string> = {}; const linkOfFile: Record<string, string> = {};
const isAgent = (t: Term) => /claude|codex|\bpi\b/.test([t.agent, ...t.argv, ...(t.fg?.argv || [])].join(' '));
for (const t of Object.values(terms).sort((a, b) => (a.c ?? 0) - (b.c ?? 0))) {
  if (!isAgent(t)) continue;
  const m = sessionOfTerminal(t.t, { ...t.info, agent: t.agent });
  if (m?.file && fs.existsSync(m.file)) { termOfFile[m.file] = t.t; linkOfFile[m.file] = m.how; }
}

// ---------- sessions ----------
const files: [string, number][] = [];
for (const root of Object.values(ROOTS)) for (const f of walk(root, (n) => n.endsWith('.jsonl'))) {
  try { const st = fs.statSync(f); if (st.mtimeMs >= since) files.push([f, st.mtimeMs]); } catch {}
}
const chosen = new Set(files.sort((a, b) => b[1] - a[1]).slice(0, MAX).map(([f]) => f));
for (const f of Object.keys(termOfFile)) chosen.add(f);

const topCache: Record<string, string | null> = {};
function toplevel(cwd: string | null | undefined) {
  if (!cwd) return null;
  if (cwd in topCache) return topCache[cwd];
  let top = null; try { top = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  return (topCache[cwd] = top);
}
function worktreeName(cwd: string | null | undefined) {
  const top = toplevel(cwd) || cwd || '?';
  const m = /\.herdr\/worktrees\/([^/]+)\/([^/]+)/.exec(top);
  return m ? m[1] + ' / ' + m[2] : path.basename(top);
}
const cleanPrompt = (p: string | null | undefined) => { const a = /<command-args>([\s\S]*?)<\/command-args>/.exec(p || ''); const n = /<command-name>([^<]+)<\/command-name>/.exec(p || ''); return ((n ? n[1] + ' ' : '') + (a ? a[1] : p || '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100); };
function unionK(xs: Segment[]) { xs = xs.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]); const out: Segment[] = []; for (const [a, b, k] of xs) { const l = out.at(-1); if (l && a <= l[1]) { l[1] = Math.max(l[1], b); if (k === 'w') l[2] = 'w'; } else out.push([a, b, k]); } return out; }
// A command given as a list comes back as one: the casts where this is read keep what that does.
const inputText = (c: Call) => { const i = c.input; if (i == null) return ''; if (typeof i === 'string') return i; return i.command ?? i.cmd ?? JSON.stringify(i); };

// Lifecycle files a session wrote (not merely read): file-writing tools, or a shell/patch that names the file.
const WRITE_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit|write|edit|apply_patch)$/;
const LC_RE = /docs\/context-engineering\/[^/\s"'`]+\/(intent|overview|spec|plan|tasks)\.md/g;
function lifecycleWrites(s: Parsed) {
  const out = new Set<string>();
  for (const c of s.tools) {
    // Only the target path counts: a written file's content may mention other lifecycle files.
    const i = (c.input || {}) as ToolObject; // a string has none of these fields
    const targets = WRITE_TOOLS.test(c.name) ? [i.file_path ?? i.path ?? i.notebook_path ?? ''] : [];
    const blob = typeof c.input === 'string' ? c.input : JSON.stringify(c.input || '');
    for (const m of blob.matchAll(/\*\*\* (?:Add|Update) File: ([^\n\\]+)/g)) targets.push(m[1]);
    for (const p of targets) for (const m of String(p).matchAll(LC_RE)) out.add(m[0]);
  }
  return [...out];
}

function summarize(s: Parsed, a: Analysis, file: string): Session {
  const top = s.tools.filter((t) => !t.nested);
  const asks = s.tools.filter((t) => /AskUserQuestion/.test(t.name)).map((t) => t.start);
  const isWait = (t: Call) => /AskUserQuestion/.test(t.name) || asks.some((x) => Math.abs(x - (t.end ?? t.start)) < 2000);
  const segs: Segment[] = []; let wait = 0, tool = 0;
  for (const tr of s.turns) {
    const iv = unionK(top.filter((t) => t.end != null).map((t) => [Math.max(t.start, tr.start), Math.min(t.end!, tr.end), isWait(t) ? 'w' : 't']));
    let cur = tr.start;
    for (const [x, y, k] of iv) { if (x > cur) segs.push([cur, x, 'm']); segs.push([x, y, k]); if (k === 'w') wait += y - x; else tool += y - x; cur = y; }
    if (tr.end > cur) segs.push([cur, tr.end, 'm']);
  }
  const model = Math.max(0, a.active - tool - wait);
  const byTool = [...a.byTool].map(([name, e]): ToolRow => [name, e.n, e.ds.reduce((p, q) => p + q, 0), e.err, e.ds.length ? Math.max(...e.ds) : null]).sort((x, y) => y[2] - x[2] || y[1] - x[1]).slice(0, 12);
  const turns = a.turns.map((t) => { const ss = segs.filter((g) => g[0] >= t.start - 1 && g[1] <= t.end + 1); const sum = (k: Kind) => ss.filter((g) => g[2] === k).reduce((p, g) => p + g[1] - g[0], 0);
    return { prompt: cleanPrompt(t.prompt), start: t.start, dur: t.end - t.start, tools: t.tools, m: sum('m'), t: sum('t'), w: sum('w'), errors: t.errors }; });
  const alerts: Alert[] = [];
  for (const t of top) if (t.end && t.end - t.start > 30 * 60e3) alerts.push({ level: 'serious', title: 'Likely stalled', what: t.name + ' call ran ' + Math.round((t.end - t.start) / 60e3) + ' min', detail: inputText(t).slice(0, 160) as string });
  for (const [c, k] of a.repeats) if (k >= 20) alerts.push({ level: 'warning', title: 'Busy loop', what: k + '× the same command', detail: c.slice(0, 160) });
  if (a.errors.length >= 5) alerts.push({ level: 'warning', title: 'Error-prone', what: a.errors.length + ' failed tool calls', detail: a.errors.map((e) => inputText(e)).filter((x) => x && x !== '{}').slice(0, 3).map((x) => x.slice(0, 60)).join(' · ') });
  if (wait > 10e3) alerts.push({ level: 'info', title: 'Waited on you mid-turn', what: Math.round(wait / 1000) + ' s blocked on a question', detail: 'AskUserQuestion inside a turn' });
  const term = termOfFile[file] || null;
  const link = linkOfFile[file] || null;
  const tinfo = term ? terms[term] : null;
  const launchedDirectly = tinfo && !/^-?(zsh|bash|fish|nu|sh)$/.test(path.basename(tinfo.argv[0] || '')) || (tinfo && path.basename(tinfo.argv[0] || '') === 'sh' && tinfo.argv.length > 1 && !/^-/.test(tinfo.argv[1]));
  if (launchedDirectly && tinfo?.c && s.start - tinfo.c > 60e3) alerts.push({ level: 'warning', title: 'Slow start', what: 'session began ' + Math.round((s.start - tinfo.c) / 1000) + ' s after its terminal', detail: 'Something blocked startup (e.g. a trust or login prompt)' });
  const top0 = toplevel(s.cwd);
  return {
    id: s.id || path.basename(file, '.jsonl'), harness: s.harness, file, terminal: term, link, cwd: s.cwd, toplevel: top0, worktree: worktreeName(s.cwd), group: worktreeName(s.cwd),
    branch: s.branch, model: [...s.models].join(', '), start: s.start, end: s.end, prompts: s.prompts.length,
    title: cleanPrompt(s.prompts[0]?.text || ''),
    st: { wall: a.wall, active: a.active, model, tool, wait, idle: a.idle, calls: top.length, nested: s.tools.length - top.length, errors: a.errors.length, out: s.tokens.out, inp: s.tokens.in, cache: s.tokens.cacheRead, cost: s.costUSD },
    segs: segs.map(([x, y, k]): Segment => [Math.round(x), Math.round(y), k]), turns, byTool,
    cmds: [...a.cmds].sort((x, y) => y[1] - x[1]).slice(0, 12),
    slow: a.slow.slice(0, 6).map((c): Session['slow'][number] => [c.d, c.name, c.name === 'Poll' ? '(waits for a running REPL script)' : (inputText(c) as string).replace(/\s+/g, ' ').slice(0, 140)]),
    alerts, skills: [...a.skills], lifecycle: [...a.lifecycle], writes: lifecycleWrites(s), hcOps: a.hcOps.length,
  };
}

const sessions: Session[] = [];
for (const f of chosen) {
  try {
    const s = parse(f);
    if (!s.prompts.length && !s.tools.length) continue;
    sessions.push(summarize(s, analyze(s), f));
  } catch (e) { errors.push(path.basename(f) + ': ' + (e as Error).message); }
}
sessions.sort((a, b) => b.start - a.start);
const byTerm = Object.fromEntries(sessions.filter((s) => s.terminal).map((s): [string, Session] => [s.terminal!, s]));

// ---------- trees ----------
const trees: Tree[] = [];
for (const root of Object.values(terms)) {
  if (root.parent && terms[root.parent]) continue; // not a root
  if (!kids[root.t]) continue;
  const rows: Tree['rows'] = [];
  const visit = (t: string, depth: number) => {
    const x = terms[t]; const s = byTerm[t];
    rows.push({ t, depth, key: s?.id || null, label: s ? s.harness : (x.agent || path.basename(x.argv[0] || '?')), link: s ? (depth ? s.link : 'root') : (isAgent(x) ? 'unresolved' : 'no agent'),
      c: x.c, f: x.f, state: x.state, where: x.where });
    for (const k of (kids[t] || []).sort((a, b) => (terms[a].c ?? 0) - (terms[b].c ?? 0))) visit(k, depth + 1);
  };
  visit(root.t, 0);
  if (!rows.some((r) => r.depth && r.key)) continue;
  const rootS = byTerm[root.t];
  if (rootS) for (const r of rows) if (r.key) { const s = sessions.find((x) => x.id === r.key); if (s) s.group = rootS.worktree; }
  trees.push({ root: root.t, title: rootS?.title || root.where || root.t, c: root.c, rows });
}
trees.sort((a, b) => (b.c ?? 0) - (a.c ?? 0));

// ---------- lifecycle ----------
const STAGES = ['intent', 'overview', 'spec', 'plan', 'tasks'];
const lifecycle: Subject[] = [];
for (const top of [...new Set(sessions.map((s) => s.toplevel!).filter(Boolean))]) {
  const dir = path.join(top, 'docs/context-engineering');
  let subjects: string[] = []; try { subjects = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
  let branch = null; try { branch = execFileSync('git', ['-C', top, 'branch', '--show-current'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  for (const subject of subjects) {
    const stages = STAGES.map((stage): Stage => {
      let mtime = null; try { mtime = fs.statSync(path.join(dir, subject, stage + '.md')).mtimeMs; } catch {}
      const touched = sessions.filter((s) => s.toplevel === top && s.writes.some((p) => p.includes(subject + '/' + stage + '.md')));
      return { stage, exists: mtime != null, mtime, sessions: touched.map((s) => s.id), active: touched.reduce((p, s) => p + s.st.active, 0) } as Stage; // state is set below
    });
    const last = stages.map((s) => s.exists).lastIndexOf(true);
    for (const [i, s] of stages.entries()) s.state = s.exists ? 'done' : i < last && s.stage !== 'overview' ? 'missing' : 'todo';
    const latest = Math.max(0, ...stages.map((s) => s.mtime || 0));
    lifecycle.push({ subject, worktree: worktreeName(top), branch, branchMatches: !!branch && branch.includes(subject), stages, latest });
  }
}
lifecycle.sort((a, b) => b.latest - a.latest);

const out: Summary = { generated: Date.now(), days: DAYS, sessions, trees, lifecycle, errors };
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT + '.tmp', JSON.stringify(out));
fs.renameSync(OUT + '.tmp', OUT);
console.log(JSON.stringify({ out: OUT, sessions: sessions.length, trees: trees.length, subjects: lifecycle.length, errors: errors.length, bytes: fs.statSync(OUT).size }));
