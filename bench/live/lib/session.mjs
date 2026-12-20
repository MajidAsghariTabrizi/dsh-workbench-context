// Session-log reader, coded against the observed rc.7 log: plain JSONL, one event per line
// {type, seq, time, data}; the first line is a header {type:'session', id, cwd, ...}.
//   assistant/chunk    data.chunk.usage        {inputTokens, outputTokens, cacheReadTokens?} — one 'usage' chunk per step
//   assistant/message  data.message.source     {provider, model} per step; content[] text items = the answer
//   request/context    data.{provider, model}  not emitted per step on rc.7 — fallback only
//   router/decision    data.actual {provider, model}                    — fallback only
//   tool/call          data.{callId, name, arguments}                   — arguments is a JSON string
//   tool/result        data.message.content[] {type:'tool-result', toolCallId, isError}
//   turn/end           data.reason {kind: completed|error|aborted|interrupted, error:{code,message}}
//   llm/retry          data.{provider, failure:{code,message}}           (RATE_LIMIT, QUOTA, AUTH, SERVER observed)
//   compaction/summary data.{provider, model, usage}                    (a real, separately routed model call)
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import { join } from 'node:path';
import { WORKBENCH_TOOL } from './config.mjs';
import { addUsage } from './usage.mjs';

export function parseEvents(text) {
  const events = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { /* a torn last line after a kill is expected */ }
  }
  return events;
}

export function parseSessionLog(text) {
  const s = {
    sessionId: null, eventCount: 0, usage: {}, usageSource: 'assistant/chunk', compactionUsage: {}, compactions: 0,
    perTurn: [], route: { provider: null, model: null }, distinctRoutes: [], routeCaptured: false,
    toolCalls: 0, workbenchCalls: 0, toolErrors: 0, finalText: null, lastTurnEnd: null, errorSignals: [],
  };
  const events = parseEvents(text);
  s.eventCount = events.length;
  const fallbackTurns = [], messageUsage = {};
  let lastText = null;
  for (const e of events) {
    const d = e.data ?? {};
    switch (e.type) {
      case 'session': s.sessionId = e.id ?? null; break;
      case 'assistant/chunk': if (d.chunk?.usage) addUsage(s.usage, d.chunk.usage); break;
      case 'assistant/message': {
        const src = d.message?.source ?? {};
        s.perTurn.push({ turn: d.turn ?? null, step: d.step ?? null, provider: src.provider ?? null, model: src.model ?? null });
        if (d.usage) addUsage(messageUsage, d.usage);
        const text = (d.message?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
        if (text.trim()) lastText = text;
        break;
      }
      case 'request/context': fallbackTurns.push({ turn: null, step: null, provider: d.provider ?? null, model: d.model ?? null }); break;
      case 'router/decision': if (d.actual) fallbackTurns.push({ turn: d.turn ?? null, step: d.step ?? null, provider: d.actual.provider ?? null, model: d.actual.model ?? null }); break;
      case 'tool/call': s.toolCalls++; if (d.name === WORKBENCH_TOOL) s.workbenchCalls++; break;
      case 'tool/result': for (const c of d.message?.content ?? []) if (c.type === 'tool-result' && c.isError) s.toolErrors++; break;
      case 'turn/end': {
        const r = d.reason ?? {};
        s.lastTurnEnd = { source: 'turn/end', turn: d.turn ?? null, kind: r.kind ?? null, code: r.error?.code ?? null, message: r.error?.message ? String(r.error.message).slice(0, 300) : null };
        break;
      }
      case 'llm/retry': if (d.failure) s.errorSignals.push({ source: 'llm/retry', turn: d.turn ?? null, step: d.step ?? null, provider: d.provider ?? null, code: d.failure.code ?? null, message: String(d.failure.message ?? '').slice(0, 300) }); break;
      case 'compaction/summary': s.compactions++; if (d.usage) addUsage(s.compactionUsage, d.usage); break;
    }
  }
  s.finalText = lastText;
  if (!s.perTurn.some((t) => t.provider && t.model) && fallbackTurns.some((t) => t.provider && t.model)) s.perTurn = fallbackTurns;
  const counts = new Map();
  for (const t of s.perTurn) {
    if (!t.provider || !t.model) continue;
    const k = t.provider + '\u0000' + t.model;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  s.distinctRoutes = [...counts.keys()].map((k) => k.replace('\u0000', '/'));
  if (counts.size) {
    s.routeCaptured = true;
    const top = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a))[0].split('\u0000');
    s.route = { provider: top[0], model: top[1] };
  }
  if (Object.keys(s.usage).length === 0 && Object.keys(messageUsage).length) { s.usage = messageUsage; s.usageSource = 'assistant/message'; }
  return s;
}

// <root>/**/session[.vN].jsonl[.zstd] — the overlay pins root per task-run, so there is normally exactly one.
// Plain JSONL is expected (the overlay sets compression: none); a .zstd file is still read if a settings layer
// ever overrides that row, so a compressed log can never silently become 'session_error'.
export const SESSION_LOG_RE = /session(\.v\d+)?\.jsonl(\.zstd)?$/;
export function findSessionLog(root) {
  if (!existsSync(root)) return null;
  const hits = readdirSync(root, { recursive: true })
    .filter((n) => SESSION_LOG_RE.test(String(n)))
    .map((n) => join(root, String(n)))
    .filter((p) => { try { return statSync(p).isFile(); } catch { return false; } });
  if (!hits.length) return null;
  hits.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return hits[0];
}

export const readSessionLog = (path) => {
  if (!path) return '';
  const buf = readFileSync(path);
  if (!String(path).endsWith('.zstd')) return buf.toString('utf8');
  try { return zstdDecompressSync(buf).toString('utf8'); } catch { return ''; } // torn/corrupt frame: the caller reports session_error, never a crash
};
