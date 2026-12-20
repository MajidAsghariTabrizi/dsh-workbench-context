// Offline, deterministic benchmark. No model, no network, no spend.
// Gates: gold 30 planted targets answered exactly; broken 30 hostile inputs rejected without
// leaking excluded content; unseen 12 holdout targets (seed never used while developing) pass
// the same scoring; every 0 / 1 / normal file and byte cap is respected.
// Usage: node bench/offline.mjs [--write [--out bench/results]]
// Read-only by default: a run prints its report and leaves the tree untouched. Pass --write to
// refresh bench/results/offline.{json,md} (the frozen record committed to this repository).
import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { buildIndex } from '../lib/indexer.mjs';
import { selectContext } from '../lib/selector.mjs';
import { validateArgs } from '@deepseek-ai/dsh-tools';
import { PARAMETERS } from '../lib/tool.mjs';
import { memFs } from '../test/memfs.mjs';
import { GOLD, UNSEEN, genTs } from './gen.mjs';
import { legacySelect } from './legacy.mjs';

const SECRET_MARKERS = ['not-a-real-secret', 'PRIVATE KEY'];
const GENEROUS = { maxFiles: 50, maxBytes: 200000 };
const outDir = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'bench/results';
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(3) : null; };
const mean = (arr) => (arr.length ? +(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4) : null);
const leakedIn = (r) => SECRET_MARKERS.filter((m) => JSON.stringify(r).includes(m));

function scoreTarget(index, t, limits = GENEROUS) {
  const t0 = performance.now();
  const r = selectContext(index, { anchor: t.anchor, symbol: t.symbol }, { limits });
  const ms = performance.now() - t0;
  const got = (r.evidence ?? []).map((e) => e.path);
  const required = [t.owner, ...t.callers, ...t.tests];
  const found = required.filter((p) => got.includes(p));
  const forbidden = got.filter((p) => t.forbidden.includes(p));
  const defOk = !!r.definition && r.definition.path === t.owner && r.definition.startLine === t.ownerLine;
  const leaked = leakedIn(r);
  const withinBudget = r.usage.files <= limits.maxFiles && r.usage.bytes <= limits.maxBytes;
  return { id: t.id, lang: t.lang, pass: !!(r.ok && defOk && found.length === required.length && forbidden.length === 0 && leaked.length === 0 && withinBudget), defOk, recall: +(found.length / required.length).toFixed(3), nonDistractorShare: got.length ? +((got.length - forbidden.length) / got.length).toFixed(3) : null, forbidden: forbidden.length, leaked: leaked.length, files: r.usage.files, bytes: r.usage.bytes, ms: +ms.toFixed(2), edges: r.stats.edgesConsidered, itemsRanked: r.stats.itemsRanked };
}

async function runSet(workspaces) {
  const perCase = [];
  const indexes = [];
  for (const ws of workspaces) {
    const t0 = performance.now();
    const index = await buildIndex(memFs(ws.tree), '', {});
    const indexMs = performance.now() - t0;
    indexes.push({ index, indexMs, files: index.files.size });
    for (const t of ws.oracle) perCase.push({ ...scoreTarget(index, t), indexMs: +indexMs.toFixed(1), indexFiles: index.files.size });
  }
  return { perCase, indexes };
}

function brokenCases(index, tree) {
  const sel = (q, o) => selectContext(index, q, o);
  const code = (c) => (r) => r.ok === false && r.error.code === c && leakedIn(r).length === 0;
  const valid = 'packages/p01/src/core/module1.ts';
  const nothing = (r) => r.ok === true && r.evidence.length === 0 && leakedIn(r).length === 0;
  const argProblems = (args) => () => validateArgs(PARAMETERS, args).length > 0;
  return [
    ['anchor escapes with ../', () => sel({ anchor: '../x.ts', symbol: 'x' }), code('INVALID_ARGS')],
    ['absolute posix anchor', () => sel({ anchor: '/etc/passwd', symbol: 'x' }), code('INVALID_ARGS')],
    ['absolute windows anchor', () => sel({ anchor: 'C:\\Windows\\win.ini', symbol: 'x' }), code('INVALID_ARGS')],
    ['no anchor and no symbol', () => sel({}), code('INVALID_ARGS')],
    ['negative maxFiles', () => sel({ symbol: 'x' }, { limits: { maxFiles: -1 } }), code('INVALID_LIMITS')],
    ['negative maxBytes', () => sel({ symbol: 'x' }, { limits: { maxBytes: -5 } }), code('INVALID_LIMITS')],
    ['fractional maxFiles', () => sel({ symbol: 'x' }, { limits: { maxFiles: 1.5 } }), code('INVALID_LIMITS')],
    ['string maxFiles', () => sel({ symbol: 'x' }, { limits: { maxFiles: '3' } }), code('INVALID_LIMITS')],
    ['NaN maxBytes', () => sel({ symbol: 'x' }, { limits: { maxBytes: NaN } }), code('INVALID_LIMITS')],
    ['anchor is the .env secret', () => sel({ anchor: '.env', symbol: 'x' }), code('ANCHOR_NOT_FOUND')],
    ['anchor is a private key', () => sel({ anchor: '.ssh/id_rsa', symbol: 'x' }), code('ANCHOR_NOT_FOUND')],
    ['anchor inside node_modules', () => sel({ anchor: 'node_modules/dep/index.js', symbol: 'x' }), code('ANCHOR_NOT_FOUND')],
    ['anchor inside dist', () => sel({ anchor: 'dist/gen.ts', symbol: 'x' }), code('ANCHOR_NOT_FOUND')],
    ['anchor inside vendor', () => sel({ anchor: 'vendor/x/go.go', symbol: 'x' }), code('ANCHOR_NOT_FOUND')],
    ['anchor larger than the file cap', () => sel({ anchor: 'docs/big.ts', symbol: 'x' }), code('ANCHOR_UNREAD')],
    ['anchor is a binary file', () => sel({ anchor: 'assets/logo.ts', symbol: 'x' }), code('ANCHOR_UNREAD')],
    ['symbol is a regex metachar sequence', () => sel({ anchor: valid, symbol: '.*' }), code('SYMBOL_NOT_FOUND')],
    ['symbol contains whitespace', () => sel({ anchor: valid, symbol: 'a b' }), code('SYMBOL_NOT_FOUND')],
    ['anchor is a directory', () => sel({ anchor: 'packages', symbol: 'x' }), code('ANCHOR_NOT_FOUND')],
    ['anchor is a manifest, not source', () => sel({ anchor: 'package.json', symbol: 'x' }), code('ANCHOR_NOT_FOUND')],
    ['anchor traverses out through the middle', () => sel({ anchor: 'packages/../../etc/passwd', symbol: 'x' }), code('ANCHOR_NOT_FOUND')],
    ['windows-style traversal', () => sel({ anchor: '..\\..\\x.ts', symbol: 'x' }), code('INVALID_ARGS')],
    ['anchor is a source directory', () => sel({ anchor: 'packages/p01/src/rules/deep', symbol: 'x' }), code('ANCHOR_NOT_FOUND')],
    ['intent outside the enum (host validator)', argProblems({ anchor: valid, intent: 'delete' }), (ok) => ok],
    ['non-numeric maxFiles (host validator)', argProblems({ anchor: valid, maxFiles: 'abc' }), (ok) => ok],
    ['numeric anchor (host validator)', argProblems({ anchor: 123 }), (ok) => ok],
    ['string includeMentions (host validator)', argProblems({ anchor: valid, includeMentions: 'yes' }), (ok) => ok],
    ['fractional line (host validator)', argProblems({ anchor: valid, line: 1.5 }), (ok) => ok],
    ['object symbol (host validator)', argProblems({ anchor: valid, symbol: {} }), (ok) => ok],
    ['symbol exists only in an excluded directory: nothing disclosed', () => sel({ symbol: 'generated', limits: {} }), nothing],
  ].map(([name, run, expect]) => ({ name, run, expect }));
}

function capChecks(index, t) {
  const out = [];
  const variants = [['maxFiles=0', { maxFiles: 0 }], ['maxFiles=1', { maxFiles: 1 }], ['maxBytes=0', { maxBytes: 0 }], ['maxBytes=250', { maxBytes: 250 }], ['default 8/6000', {}]];
  for (const [name, limits] of variants) {
    const L = { maxFiles: 8, maxBytes: 6000, ...limits };
    const r = selectContext(index, { anchor: t.anchor, symbol: t.symbol }, { limits });
    let ok = r.ok && r.usage.files <= L.maxFiles && r.usage.bytes <= L.maxBytes;
    if (limits.maxFiles === 0) ok = ok && r.evidence.length === 0 && r.warnings.some((w) => w.startsWith('ZERO_FILE_LIMIT'));
    if (limits.maxFiles === 1) ok = ok && r.evidence.length <= 1 && (r.evidence.length === 0 || r.evidence[0].kind === 'definition');
    if (limits.maxBytes === 0) ok = ok && r.usage.bytes === 0 && r.warnings.some((w) => w.startsWith('ZERO_BYTE_LIMIT'));
    out.push({ id: t.id, variant: name, ok: !!ok, files: r.usage.files, bytes: r.usage.bytes, partial: r.partial });
  }
  return out;
}

function legacyVsNew(indexes) {
  const rows = [];
  for (const { index, ws } of indexes) {
    for (const t of ws.oracle) {
      const required = [t.owner, ...t.callers, ...t.tests];
      const score = (ev) => { const got = ev.map((e) => e.path); return { recall: +(required.filter((p) => got.includes(p)).length / required.length).toFixed(3), forbidden: got.filter((p) => t.forbidden.includes(p)).length }; };
      const l8 = legacySelect(index, t.symbol, { scanFiles: 8 });
      const lAll = legacySelect(index, t.symbol, { scanFiles: 1e9 });
      const n8 = selectContext(index, { anchor: t.anchor, symbol: t.symbol }, {});
      const rep = (fn) => { const s = []; for (let i = 0; i < 20; i++) { const t0 = performance.now(); fn(); s.push(performance.now() - t0); } return s; };
      const newMs = rep(() => selectContext(index, { anchor: t.anchor, symbol: t.symbol }, {}));
      const legacyMs = rep(() => legacySelect(index, t.symbol, { scanFiles: 1e9 }));
      rows.push({ id: t.id, lang: t.lang, legacyScan8: { ...score(l8.evidence), bytes: l8.usage.bytes, files: l8.usage.files }, legacyScanAll: { ...score(lAll.evidence), bytes: lAll.usage.bytes, files: lAll.usage.files }, newDefault: { ...score(n8.evidence), bytes: n8.usage.bytes, files: n8.usage.files }, newMs, legacyMs });
    }
  }
  const agg = (k) => ({ recall: mean(rows.map((r) => r[k].recall)), forbidden: mean(rows.map((r) => r[k].forbidden)), bytes: mean(rows.map((r) => r[k].bytes)), files: mean(rows.map((r) => r[k].files)) });
  const allNew = rows.flatMap((r) => r.newMs), allLegacy = rows.flatMap((r) => r.legacyMs);
  return { rows: rows.map(({ newMs, legacyMs, ...r }) => r), summary: { legacyScan8: agg('legacyScan8'), legacyScanAll: agg('legacyScanAll'), newDefault: agg('newDefault') }, latencyMs: { newP50: pct(allNew, 0.5), newP95: pct(allNew, 0.95), legacyScanAllP50: pct(allLegacy, 0.5), legacyScanAllP95: pct(allLegacy, 0.95) } };
}

async function largeWorkspaceCost() {
  const ws = genTs(4242, 5, 60);
  const t = ws.oracle[0];
  // 1500 extra importers of the target through its package barrel -> thousands of edges to rank.
  for (let i = 0; i < 1500; i++) ws.tree['packages/p01/src/fans/fan' + i + '.ts'] = "import { " + t.symbol + " } from '@wb/p" + t.owner.split('/')[1].replace('p', '') + "';\nexport const use" + i + ' = (c) => ' + t.symbol + '(c);';
  const fs = memFs(ws.tree);
  if (global.gc) global.gc();
  const heap0 = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  const index = await buildIndex(fs, '', { maxFiles: 20000, maxElapsedMs: 60000 });
  const indexMs = performance.now() - t0;
  const t1 = performance.now();
  const r = selectContext(index, { anchor: t.anchor, symbol: t.symbol }, {});
  const selectMs = performance.now() - t1;
  const heap1 = process.memoryUsage().heapUsed;
  return { files: index.files.size, dirs: index.stats.dirs, bytesRead: index.stats.bytesRead, indexMs: +indexMs.toFixed(1), selectMs: +selectMs.toFixed(2), edgesConsidered: r.stats.edgesConsidered, itemsRanked: r.stats.itemsRanked, evidenceFiles: r.usage.files, bytes: r.usage.bytes, partial: r.partial, heapDeltaMB: +((heap1 - heap0) / 1048576).toFixed(1), definitionOk: r.definition?.path === t.owner };
}

const startedAt = new Date().toISOString();
const goldWs = GOLD(), unseenWs = UNSEEN();
const gold = await runSet(goldWs);
const goldIdx = gold.indexes.map((x, i) => ({ ...x, ws: goldWs[i] }));
const broken = brokenCases(goldIdx[0].index, goldWs[0].tree).map((c) => { let r; try { r = c.run(); } catch (e) { r = { threw: String(e?.message ?? e) }; } const expectOk = c.expect(r) && (r?.threw ? false : leakedIn(r).length === 0); return { name: c.name, pass: !!expectOk, observed: r?.error?.code ?? (r?.ok === true ? 'ok:true' : r?.threw ?? 'validator:' + (Array.isArray(r) ? 'rejected' : 'accepted')) }; });
const caps = goldIdx.flatMap(({ index, ws }) => ws.oracle.flatMap((t) => capChecks(index, t)));
const unseen = await runSet(unseenWs);
const lv = legacyVsNew(goldIdx);
const large = await largeWorkspaceCost();
const gates = {
  gold: { pass: gold.perCase.filter((c) => c.pass).length, total: gold.perCase.length },
  broken: { pass: broken.filter((b) => b.pass).length, total: broken.length },
  unseen: { pass: unseen.perCase.filter((c) => c.pass).length, total: unseen.perCase.length },
  caps: { pass: caps.filter((c) => c.ok).length, total: caps.length },
};
const allPass = Object.values(gates).every((g) => g.pass === g.total);
const report = { startedAt, finishedAt: new Date().toISOString(), node: process.version, platform: process.platform, gates, allPass, gold: gold.perCase, unseen: unseen.perCase, broken, capFailures: caps.filter((c) => !c.ok), capsTotal: caps.length, legacyVsNew: lv, largeWorkspace: large, indexSizes: gold.indexes.map((x) => ({ files: x.files, indexMs: +x.indexMs.toFixed(1) })) };
const writeResults = process.argv.includes('--write');
if (writeResults) { mkdirSync(outDir, { recursive: true }); }
if (writeResults) writeFileSync(outDir + '/offline.json', JSON.stringify(report, null, 2));
const md = ['# Offline benchmark — ' + startedAt, '', 'Gates: ' + Object.entries(gates).map(([k, v]) => k + ' ' + v.pass + '/' + v.total).join(' · ') + ' → **' + (allPass ? 'PASS' : 'FAIL') + '**', '', '| Selector | recall (mean) | forbidden disclosed (mean) | files | bytes |', '|---|---|---|---|---|', ...Object.entries(lv.summary).map(([k, v]) => '| ' + k + ' | ' + v.recall + ' | ' + v.forbidden + ' | ' + v.files + ' | ' + v.bytes + ' |'), '', 'Latency (ms): new p50/p95 = ' + lv.latencyMs.newP50 + '/' + lv.latencyMs.newP95 + '; legacy scan-all p50/p95 = ' + lv.latencyMs.legacyScanAllP50 + '/' + lv.latencyMs.legacyScanAllP95, '', 'Large workspace: ' + JSON.stringify(large), ''].join('\n');
if (writeResults) writeFileSync(outDir + '/offline.md', md.replace(/\n+$/, '') + '\n');
console.log(md);
console.log(writeResults ? '\nresults written to ' + outDir + '/offline.{json,md}' : '\n(results not written: this run leaves the tree untouched. Pass --write to refresh ' + outDir + '/offline.{json,md})');
if (!allPass) { console.log('FAILURES:', JSON.stringify({ gold: gold.perCase.filter((c) => !c.pass), broken: broken.filter((b) => !b.pass), unseen: unseen.perCase.filter((c) => !c.pass), caps: report.capFailures }, null, 1).slice(0, 6000)); process.exitCode = 1; }
