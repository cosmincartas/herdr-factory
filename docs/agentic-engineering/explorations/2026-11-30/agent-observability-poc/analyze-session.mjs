#!/usr/bin/env node
// POC: analyze one coding-agent session (Claude Code, Codex, Pi) and, with --tree,
// the hc terminals it spawned. Read-only. No dependencies.
// Usage: node analyze-session.mjs <session-id | path.jsonl | tNN> [--tree] [--json]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const HOME = os.homedir();
const ROOTS = {
  claude: path.join(HOME, '.claude/projects'),
  codex: path.join(HOME, '.codex/sessions'),
  pi: path.join(HOME, '.pi/agent/sessions'),
};
const ACP_MAP = path.join(HOME, '.local/state/herdr-acp-view/terminals');

// ---------- locate ----------
function walk(dir, pred, out = [], depth = 0) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth < 5 && e.name !== 'subagents' && e.name !== 'tool-results') walk(p, pred, out, depth + 1);
    else if (e.isFile() && pred(e.name, p)) out.push(p);
  }
  return out;
}
function harnessOf(file) {
  if (file.startsWith(ROOTS.codex)) return 'codex';
  if (file.startsWith(ROOTS.pi)) return 'pi';
  return 'claude';
}
function locate(id) {
  if (id.endsWith('.jsonl') && fs.existsSync(id)) return path.resolve(id);
  for (const root of Object.values(ROOTS)) {
    const hit = walk(root, (n) => n.endsWith('.jsonl') && n.includes(id));
    if (hit.length) return hit.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  }
  return null;
}
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const ms = (t) => (typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(t));

// ---------- normalized session ----------
// { harness, id, file, cwd, branch, models:Set, start, end, prompts:[{ts,text}], turns:[{start,end}],
//   tools:[{id,name,start,end,error,input,nested}], tokens:{in,out,cacheRead}, costUSD, notes:[] }
function blank(harness, file) {
  return { harness, file, id: null, cwd: null, branch: null, models: new Set(), start: Infinity, end: -Infinity,
    prompts: [], turns: [], tools: [], tokens: { in: 0, out: 0, cacheRead: 0 }, costUSD: null, notes: [], subagents: [] };
}
const touch = (s, t) => { if (Number.isFinite(t)) { s.start = Math.min(s.start, t); s.end = Math.max(s.end, t); } };
const textOf = (c) => typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text' || b.type === 'input_text').map((b) => b.text).join('\n') : '';

function parseClaude(file) {
  const s = blank('claude', file);
  const byId = new Map(); const seenMsg = new Set(); let cost = null; const turnDur = [];
  let lastActivity = null;
  for (const o of readJsonl(file)) {
    s.id ||= o.sessionId; const t = o.timestamp ? ms(o.timestamp) : NaN;
    if (o.cwd) s.cwd ||= o.cwd; if (o.gitBranch) s.branch ||= o.gitBranch;
    if (o.type === 'cost-state') cost = o;
    if (o.type === 'system' && o.subtype === 'turn_duration') turnDur.push({ end: t, durationMs: o.durationMs });
    if (o.type === 'user' && !o.isMeta && !o.isVirtual) {
      const c = o.message?.content;
      const isToolResult = Array.isArray(c) && c.some((b) => b.type === 'tool_result');
      if (!isToolResult && o.origin?.kind === 'human') { s.prompts.push({ ts: t, text: textOf(c) }); }
    }
    if (o.type === 'assistant') {
      touch(s, t); lastActivity = t;
      const m = o.message || {}; if (m.model && m.model !== '<synthetic>') s.models.add(m.model);
      if (m.id && m.usage && !seenMsg.has(m.id)) { seenMsg.add(m.id); s.tokens.in += m.usage.input_tokens || 0; s.tokens.out += m.usage.output_tokens || 0; s.tokens.cacheRead += m.usage.cache_read_input_tokens || 0; }
      for (const b of m.content || []) if (b.type === 'tool_use') {
        const call = { id: b.id, name: b.name, start: t, end: null, error: false, input: b.input, nested: !!o.isVirtual };
        byId.set(b.id, call); s.tools.push(call);
      }
    }
    if (o.type === 'user' && Array.isArray(o.message?.content)) for (const b of o.message.content) if (b.type === 'tool_result') {
      const call = byId.get(b.tool_use_id); if (call) { call.end = t; call.error = !!b.is_error; }
      touch(s, t);
    }
    if (o.type === 'user') touch(s, t);
  }
  if (cost) { s.costUSD = cost.totalCostUSD; s.notes.push('claude cost-state: api ' + fmt(cost.totalAPIDuration) + ', tool ' + fmt(cost.totalToolDuration) + ' (harness-reported)'); }
  // turns: prefer harness-reported durations; fall back to prompt -> last activity
  if (turnDur.length) s.turns = turnDur.map((d) => ({ start: d.end - d.durationMs, end: d.end }));
  else s.turns = promptTurns(s);
  // subagents (Task tool) live next to the transcript
  const subDir = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents');
  try {
    for (const f of fs.readdirSync(subDir).filter((n) => n.endsWith('.jsonl'))) {
      const sub = parseClaude(path.join(subDir, f)); sub.harness = 'claude-subagent';
      try { const meta = JSON.parse(fs.readFileSync(path.join(subDir, f.replace('.jsonl', '.meta.json')), 'utf8')); sub.agentType = meta.agentType; } catch {}
      s.subagents.push(sub);
    }
  } catch {}
  return s;
}

function parseCodex(file) {
  const s = blank('codex', file); const byId = new Map(); let lastTotals = null; const open = new Map();
  for (const o of readJsonl(file)) {
    const t = ms(o.timestamp); const p = o.payload || {}; touch(s, t);
    if (o.type === 'session_meta') { s.id = p.id; s.cwd = p.cwd; s.branch = p.git?.branch || null; s.version = p.cli_version; }
    if (o.type === 'turn_context' && p.model) s.models.add(p.model);
    if (o.type === 'event_msg' && p.type === 'thread_settings_applied' && p.thread_settings?.model) s.models.add(p.thread_settings.model);
    if (o.type === 'event_msg' && p.type === 'task_started') open.set(p.turn_id, t);
    if (o.type === 'event_msg' && p.type === 'task_complete') s.turns.push({ start: open.get(p.turn_id) ?? t - (p.duration_ms || 0), end: t, ttft: p.time_to_first_token_ms });
    if (o.type === 'event_msg' && p.type === 'user_message') s.prompts.push({ ts: t, text: p.message || '' });
    if (o.type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'UserMessage' && !s.prompts.some((x) => Math.abs(x.ts - t) < 2000)) s.prompts.push({ ts: t, text: textOf(p.item.content) });
    if (o.type === 'event_msg' && p.type === 'token_count' && p.info?.total_token_usage) lastTotals = p.info.total_token_usage;
    if (o.type === 'response_item' && (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call')) {
      let input = p.arguments ?? p.input ?? p.action; try { if (typeof input === 'string' && input.startsWith('{')) input = JSON.parse(input); } catch {}
      const call = { id: p.call_id, name: p.name || p.type, start: t, end: null, error: false, input, nested: false };
      byId.set(p.call_id, call); s.tools.push(call);
      // code-mode: exec runs JS that calls tools.exec_command({cmd}) — surface nested shell commands
      if (typeof input === 'string') for (const m of input.matchAll(/exec_command\(\{\s*cmd\s*:\s*("(?:[^"\\]|\\.)*"|'[^']*'|`[^`]*`)/g)) {
        let cmd = m[1].slice(1, -1); try { cmd = JSON.parse(m[1]); } catch {}
        s.tools.push({ id: p.call_id + ':n', name: 'exec_command', start: t, end: t, error: false, input: { cmd }, nested: true });
      }
    }
    if (o.type === 'response_item' && /_output$/.test(p.type || '')) {
      const call = byId.get(p.call_id); if (call) { call.end = t; const out = typeof p.output === 'string' ? p.output : JSON.stringify(p.output); const ec = /exit_code\\?"?:\s*(-?\d+)/.exec(out || ''); call.error = !!(ec && ec[1] !== '0'); }
    }
  }
  if (lastTotals) s.tokens = { in: lastTotals.input_tokens || 0, out: lastTotals.output_tokens || 0, cacheRead: lastTotals.cached_input_tokens || 0 };
  if (!s.turns.length) s.turns = promptTurns(s);
  return s;
}

function parsePi(file) {
  const s = blank('pi', file); const byId = new Map(); let cost = 0, sawCost = false;
  for (const o of readJsonl(file)) {
    const t = ms(o.timestamp); touch(s, t);
    if (o.type === 'session') { s.id = o.id; s.cwd = o.cwd; }
    if (o.type === 'model_change') s.models.add(o.modelId);
    if (o.type !== 'message') continue;
    const m = o.message || {};
    if (m.role === 'user') s.prompts.push({ ts: t, text: textOf(m.content) });
    if (m.role === 'assistant') {
      if (m.model) s.models.add(m.model);
      const u = m.usage || {}; s.tokens.in += u.input || 0; s.tokens.out += u.output || 0; s.tokens.cacheRead += u.cacheRead || 0;
      if (u.cost?.total != null) { cost += u.cost.total; sawCost = true; }
      for (const b of m.content || []) if (b.type === 'toolCall') {
        const call = { id: b.id, name: b.name, start: t, end: null, error: false, input: b.arguments, nested: false };
        byId.set(b.id, call); s.tools.push(call);
      }
    }
    if (m.role === 'toolResult') {
      const call = byId.get(m.toolCallId); const end = m.timestamp ? ms(m.timestamp) : t;
      if (call) { call.end = end; call.error = !!m.isError; if (m.durationMs != null) call.start = end - m.durationMs; }
    }
  }
  if (sawCost) s.costUSD = cost;
  s.turns = promptTurns(s);
  return s;
}

// a turn = human prompt -> last agent activity before the next prompt
function promptTurns(s) {
  const marks = s.tools.flatMap((c) => [c.start, c.end]).filter(Number.isFinite);
  return s.prompts.map((p, i) => {
    const next = s.prompts[i + 1]?.ts ?? Infinity;
    const inside = marks.filter((x) => x >= p.ts && x < next);
    return { start: p.ts, end: Math.max(p.ts, ...inside, i === s.prompts.length - 1 ? s.end : -Infinity) };
  });
}

function parse(file) {
  const s = { claude: parseClaude, codex: parseCodex, pi: parsePi }[harnessOf(file)](file);
  for (const t of s.turns) { touch(s, t.start); touch(s, t.end); } // harness turn clocks can start before the first record
  return s;
}

// ---------- analysis ----------
function union(intervals) {
  const xs = intervals.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a).sort((x, y) => x[0] - y[0]);
  let total = 0, cur = null;
  for (const [a, b] of xs) { if (!cur || a > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = [a, b]; } else cur[1] = Math.max(cur[1], b); }
  return total + (cur ? cur[1] - cur[0] : 0);
}
function shellCmd(c) {
  const i = c.input || {}; const raw = typeof i === 'string' ? null : i.command ?? i.cmd ?? (Array.isArray(i.command) ? i.command.join(' ') : null);
  return typeof raw === 'string' ? raw : null;
}
function cmdHead(cmd) {
  const first = cmd.trim().split(/\n/)[0].replace(/^(cd \S+ (&&|;) ?|env \S+=\S+ |[A-Z_]+=\S+ )+/, '');
  const w = first.split(/\s+/); if (['hc', 'git', 'npm', 'pnpm', 'cargo', 'gh', 'docker', 'herdr-app'].includes(w[0])) return w.slice(0, 2).join(' ');
  return path.basename(w[0] || '?');
}
const LIFECYCLE = /docs\/context-engineering\/[^/]+\/(intent|overview|spec|plan|tasks)\.md|docs\/context-engineering\/[^/]+\/slices\//;

function analyze(s) {
  const top = s.tools.filter((c) => !c.nested);
  const active = union(s.turns.map((t) => [t.start, t.end]));
  const toolTime = union(top.map((c) => [c.start, c.end ?? c.start]));
  const wall = s.end - s.start;
  const byTool = new Map();
  for (const c of s.tools) {
    const k = (c.nested ? '↳ ' : '') + c.name; const d = c.end != null ? c.end - c.start : null;
    const e = byTool.get(k) || { n: 0, err: 0, ds: [] }; e.n++; if (c.error) e.err++; if (d != null && !c.nested) e.ds.push(d); byTool.set(k, e);
  }
  const cmds = new Map(); const repeats = new Map(); const hcOps = [];
  for (const c of s.tools) { const cmd = shellCmd(c); if (!cmd) continue;
    const h = cmdHead(cmd); cmds.set(h, (cmds.get(h) || 0) + 1);
    const key = cmd.trim().slice(0, 160); repeats.set(key, (repeats.get(key) || 0) + 1);
    for (const m of cmd.matchAll(/\bhc (run|send|keys|wait|read|kill|label)\b[^\n|;&]*/g)) hcOps.push({ ts: c.start, op: m[0].slice(0, 140) });
  }
  const lifecycle = new Set();
  for (const c of s.tools) { const blob = JSON.stringify(c.input || ''); for (const m of blob.matchAll(new RegExp(LIFECYCLE, 'g'))) lifecycle.add(m[0]); }
  const skills = new Set();
  for (const p of s.prompts) for (const m of p.text.matchAll(/<command-name>\/?([\w:-]+)<\/command-name>|^\/([\w:-]+)/gm)) skills.add(m[1] || m[2]);
  for (const c of s.tools) if (c.name === 'Skill' && c.input?.skill) skills.add(c.input.skill);
  const slow = top.filter((c) => c.end != null).map((c) => ({ ...c, d: c.end - c.start })).sort((a, b) => b.d - a.d).slice(0, 8);
  const errors = s.tools.filter((c) => c.error);
  const turns = s.turns.map((t) => {
    const p = s.prompts.filter((x) => x.ts <= t.end + 1).at(-1);
    const inT = top.filter((c) => c.start >= t.start - 1 && c.start <= t.end + 1);
    return { ...t, prompt: p?.text || '', tools: inT.length, errors: inT.filter((c) => c.error).length,
      toolMs: union(inT.map((c) => [Math.max(c.start, t.start), Math.min(c.end ?? c.start, t.end)])) };
  });
  return { wall, active, toolTime, modelTime: Math.max(0, active - toolTime), idle: Math.max(0, wall - active),
    byTool, cmds, repeats: [...repeats].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]), hcOps, lifecycle, skills, slow, errors, turns };
}

// ---------- tree (hc) ----------
function sh(cmd, args) { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } }
function terminalOfSession(id) {
  try { for (const f of fs.readdirSync(ACP_MAP)) { const j = JSON.parse(fs.readFileSync(path.join(ACP_MAP, f), 'utf8')); if (j.session_id === id) return f.replace('.json', ''); } } catch {}
  return null;
}
function sessionOfTerminal(t, info) {
  // exact: Claude SessionStart hook map. inferred: newest codex/pi session started in the child's cwd soon after creation.
  try { const j = JSON.parse(fs.readFileSync(path.join(ACP_MAP, t + '.json'), 'utf8')); return { file: j.transcript_path, how: 'exact (claude SessionStart map)' }; } catch {}
  const created = info?.created_ms; const cwd = info?.foreground?.cwd || info?.cwd; if (!created) return null;
  const cands = [];
  for (const h of ['codex', 'pi']) for (const f of walk(ROOTS[h], (n) => n.endsWith('.jsonl'))) {
    const st = fs.statSync(f); if (st.mtimeMs < created) continue;
    const first = fs.readFileSync(f, 'utf8').split('\n', 1)[0]; let j; try { j = JSON.parse(first); } catch { continue; }
    const meta = j.payload || j; const start = ms(meta.timestamp); if (meta.cwd !== cwd) continue;
    if (start >= created - 5000 && start <= created + 15 * 60_000) cands.push({ f, start, h });
  }
  // harness hint: hc's detected agent, else the launch argv (e.g. "sh hc-agent.sh codex ...")
  const hint = [info?.agent, ...(info?.argv || []), ...(info?.foreground?.argv || [])].join(' ');
  const want = /\bcodex\b/.test(hint) ? 'codex' : /\bpi\b/.test(hint) ? 'pi' : null;
  const pick = cands.filter((c) => (!want || c.h === want) && !CLAIMED.has(c.f)).sort((a, b) => a.start - b.start)[0];
  if (pick) CLAIMED.add(pick.f);
  return pick ? { file: pick.f, how: 'inferred (cwd + start time, +' + fmt(pick.start - created) + ')' } : null;
}
const CLAIMED = new Set();
function children(term) {
  const ls = sh('hc', ['ls', '--all', '--json']); if (!ls) return [];
  let all; try { all = JSON.parse(ls).terminals || []; } catch { return []; }
  const out = [];
  for (const t of all) { const g = sh('hc', ['get', t.address, '--json']); if (!g) continue; let info; try { info = JSON.parse(g); } catch { continue; }
    if (info.parent === term) out.push({ ...info, agent: t.agent }); }
  return out;
}

// ---------- render ----------
function fmt(x) { if (x == null || !Number.isFinite(x)) return '–'; const s = x / 1000; if (s < 1) return Math.round(x) + 'ms'; if (s < 60) return s.toFixed(1) + 's'; if (s < 3600) return Math.floor(s / 60) + 'm' + String(Math.round(s % 60)).padStart(2, '0') + 's'; return Math.floor(s / 3600) + 'h' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + 'm'; }
const pct = (a, b) => (b > 0 ? Math.round((100 * a) / b) + '%' : '–');
const one = (s, n = 70) => (s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const k = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
const p50 = (ds) => { if (!ds.length) return null; const x = [...ds].sort((a, b) => a - b); return x[Math.floor(x.length / 2)]; };

function render(s, a, depth = 0) {
  const H = '#'.repeat(Math.min(depth + 2, 4)); const L = [];
  L.push(H + ' ' + s.harness + ' · ' + (s.id || '?') + (s.terminal ? ' · ' + s.terminal : '') + (s.agentType ? ' · ' + s.agentType : ''));
  L.push('');
  L.push('- file: ' + s.file);
  L.push('- cwd: ' + s.cwd + (s.branch ? ' (' + s.branch + ')' : '') + ' · models: ' + ([...s.models].join(', ') || '–'));
  L.push('- span ' + new Date(s.start).toISOString().slice(0, 19) + 'Z → ' + new Date(s.end).toISOString().slice(11, 19) + 'Z · wall ' + fmt(a.wall) + ' · prompts ' + s.prompts.length + ' · tool calls ' + s.tools.filter((c) => !c.nested).length + ' (+' + s.tools.filter((c) => c.nested).length + ' nested)');
  L.push('- time: active ' + fmt(a.active) + ' (' + pct(a.active, a.wall) + ' of wall) = model/thinking ' + fmt(a.modelTime) + ' (' + pct(a.modelTime, a.active) + ') + tools ' + fmt(a.toolTime) + ' (' + pct(a.toolTime, a.active) + ') · waiting on you ' + fmt(a.idle));
  L.push('- tokens: in ' + k(s.tokens.in) + ' · out ' + k(s.tokens.out) + ' · cache read ' + k(s.tokens.cacheRead) + (s.costUSD != null ? ' · cost $' + s.costUSD.toFixed(2) : ''));
  for (const n of s.notes) L.push('- ' + n);
  if (a.skills.size) L.push('- skills/commands: ' + [...a.skills].join(', '));
  if (a.lifecycle.size) L.push('- lifecycle artifacts touched: ' + [...a.lifecycle].join(', '));
  L.push('');
  if (a.turns.length) {
    L.push('| turn | prompt | duration | tools | tool time | errors |'); L.push('|---|---|---|---|---|---|');
    a.turns.forEach((t, i) => L.push('| ' + (i + 1) + ' | ' + one(t.prompt, 60).replace(/\|/g, '/') + ' | ' + fmt(t.end - t.start) + ' | ' + t.tools + ' | ' + fmt(t.toolMs) + ' | ' + (t.errors || '') + ' |'));
    L.push('');
  }
  L.push('| tool | calls | total | p50 | max | errors |'); L.push('|---|---|---|---|---|---|');
  for (const [name, e] of [...a.byTool].sort((x, y) => y[1].ds.reduce((p, q) => p + q, 0) - x[1].ds.reduce((p, q) => p + q, 0) || y[1].n - x[1].n))
    L.push('| ' + name + ' | ' + e.n + ' | ' + (e.ds.length ? fmt(e.ds.reduce((p, q) => p + q, 0)) : '–') + ' | ' + fmt(p50(e.ds)) + ' | ' + (e.ds.length ? fmt(Math.max(...e.ds)) : '–') + ' | ' + (e.err || '') + ' |');
  L.push('');
  if (a.cmds.size) L.push('**shell commands:** ' + [...a.cmds].sort((x, y) => y[1] - x[1]).slice(0, 14).map(([c, n]) => c + ' ×' + n).join(', '), '');
  if (a.slow.length) { L.push('**slowest calls:**'); for (const c of a.slow.slice(0, 5)) L.push('- ' + fmt(c.d) + ' ' + c.name + ' — ' + one(shellCmd(c) || JSON.stringify(c.input), 90)); L.push(''); }
  if (a.errors.length) { L.push('**errors (' + a.errors.length + '):**'); for (const c of a.errors.slice(0, 6)) L.push('- ' + c.name + ' — ' + one(shellCmd(c) || JSON.stringify(c.input), 90)); L.push(''); }
  if (a.repeats.length) { L.push('**repeated commands (≥3×):**'); for (const [c, n] of a.repeats.slice(0, 5)) L.push('- ×' + n + ' ' + one(c, 90)); L.push(''); }
  if (a.hcOps.length) { L.push('**hc orchestration (' + a.hcOps.length + '):** ' + [...new Set(a.hcOps.map((o) => o.op.split(' ').slice(0, 2).join(' ')))].map((op) => op + ' ×' + a.hcOps.filter((o) => o.op.startsWith(op)).length).join(', '), ''); }
  return L.join('\n');
}

// ---------- main ----------
const argv = process.argv.slice(2); const flags = new Set(argv.filter((x) => x.startsWith('--'))); const target = argv.find((x) => !x.startsWith('--'));
if (!target) { console.error('usage: analyze-session.mjs <session-id | file.jsonl | tNN> [--tree] [--json]'); process.exit(2); }
let file, term = null;
if (/^t[0-9a-z]+$/.test(target)) { term = target; const m = sessionOfTerminal(target, JSON.parse(sh('hc', ['get', target, '--json']) || '{}')); file = m?.file; }
else file = locate(target);
if (!file) { console.error('session not found: ' + target); process.exit(1); }

const root = parse(file); root.terminal = term || terminalOfSession(root.id);
const nodes = [{ s: root, depth: 0 }];
if (flags.has('--tree') && root.terminal) {
  const visit = (t, depth) => { for (const c of children(t)) {
    const m = sessionOfTerminal(c.address, c); const label = c.address + ' (' + (c.agent || '?') + ', parent ' + t + ')';
    if (!m?.file || !fs.existsSync(m.file)) { nodes.push({ missing: label, depth }); continue; }
    const s = parse(m.file); s.terminal = c.address; s.notes.push('linked ' + m.how); nodes.push({ s, depth }); visit(c.address, depth + 1);
  } };
  visit(root.terminal, 1);
}
for (const sub of root.subagents) nodes.push({ s: sub, depth: 1 });

if (flags.has('--json')) {
  console.log(JSON.stringify(nodes.map((n) => n.s ? { ...n.s, models: [...n.s.models], subagents: undefined, analysis: (({ byTool, cmds, lifecycle, skills, ...r }) => ({ ...r, byTool: Object.fromEntries(byTool), cmds: Object.fromEntries(cmds), lifecycle: [...lifecycle], skills: [...skills] }))(analyze(n.s)), depth: n.depth } : n), null, 1));
} else {
  const out = ['# Session report: ' + (root.id || target), ''];
  if (nodes.length > 1) {
    out.push('| agent | terminal | wall | active | model | tools | tool calls | errors | tokens out |', '|---|---|---|---|---|---|---|---|---|');
    for (const n of nodes) { if (!n.s) { out.push('| ' + '  '.repeat(n.depth) + '⚠ unresolved ' + n.missing + ' | | | | | | | | |'); continue; } const a = analyze(n.s);
      out.push('| ' + '↳ '.repeat(n.depth) + n.s.harness + (n.s.agentType ? ':' + n.s.agentType : '') + ' | ' + (n.s.terminal || '–') + ' | ' + fmt(a.wall) + ' | ' + fmt(a.active) + ' | ' + fmt(a.modelTime) + ' | ' + fmt(a.toolTime) + ' | ' + n.s.tools.filter((c) => !c.nested).length + ' | ' + (a.errors.length || '') + ' | ' + k(n.s.tokens.out) + ' |'); }
    out.push('');
  }
  for (const n of nodes) if (n.s) out.push(render(n.s, analyze(n.s), n.depth));
  console.log(out.join('\n'));
}
