// Run summary: JSON + Markdown under bench/live/results/. Never merged with any historical file.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARMS, AUTHORIZED_DESIGN, RESULTS_DIR, TOKEN_CEILINGS, WORKBENCH_BUNDLE } from './config.mjs';
import { checkCeilings, sumRunUsage } from './usage.mjs';

const isPass = (r) => r?.status === 'passed';
const isFail = (r) => r?.status === 'failed';
const isOther = (r) => r && !isPass(r) && !isFail(r);
const mean = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const fmt = (n) => (n === null || n === undefined ? 'n/a' : Number(n).toLocaleString('en-US'));
const runKey = (x) => `${x.task}-r${x.round}-${x.arm}`;
const tally = (items) => items.reduce((acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }), {});
const brief = (r) => (r ? { status: r.status, wallMs: r.wallMs ?? null, grade: r.grade?.status ?? null, route: r.routeCaptured ? `${r.route.provider}/${r.route.model}` : null, usage: r.usage ?? {} } : null);

// both | A | B | neither when both arms are graded; n/a when a side is non-final; incomplete when a record is missing.
export function pairOutcome(a, b) {
  if (!a || !b) return 'incomplete';
  if (isOther(a) || isOther(b)) return 'n/a';
  if (isPass(a) && isPass(b)) return 'both';
  if (isPass(a)) return 'A';
  if (isPass(b)) return 'B';
  return 'neither';
}

export function buildSummary({ runId, plan, manifest, records, setup = null, status = 'ok', expectRoute = null, budget = null }) {
  const by = new Map(records.map((r) => [runKey(r), r]));
  const at = (task, round, arm) => by.get(`${task}-r${round}-${arm}`) ?? null;
  const rounds = [...new Set(plan.map((p) => p.round))];
  const tasks = [...new Set(plan.map((p) => p.task))];
  const arms = (arm, round) => records.filter((r) => r.arm === arm && (round === undefined || r.round === round));
  const counts = (rs) => ({ passed: rs.filter(isPass).length, failed: rs.filter(isFail).length, other: rs.filter(isOther).length, runs: rs.length });
  const passCounts = Object.fromEntries(ARMS.map((arm) => [arm, { total: counts(arms(arm)), rounds: Object.fromEntries(rounds.map((rd) => [rd, counts(arms(arm, rd))])) }]));
  const perTask = tasks.map((task) => {
    const t = manifest.find((x) => x.id === task) ?? {};
    return { task, title: t.title ?? null, category: t.category ?? null, rounds: Object.fromEntries(rounds.map((rd) => { const a = at(task, rd, 'A'), b = at(task, rd, 'B'); return [rd, { A: brief(a), B: brief(b), pair: pairOutcome(a, b) }]; })) };
  });
  const pairTally = tally(perTask.flatMap((t) => Object.values(t.rounds).map((r) => r.pair)));
  const graded = (arm) => arms(arm).filter((r) => isPass(r) || isFail(r));
  const meanWallMs = Object.fromEntries(ARMS.map((arm) => [arm, { all: mean(graded(arm).map((r) => r.wallMs).filter(Number.isFinite)), passed: mean(graded(arm).filter(isPass).map((r) => r.wallMs).filter(Number.isFinite)) }]));
  const usage = sumRunUsage(records);
  const ceil = checkCeilings(usage.buckets);
  const sum = (rs, k) => rs.reduce((a, r) => a + (Number.isFinite(r[k]) ? r[k] : 0), 0);
  const tools = Object.fromEntries(ARMS.map((arm) => [arm, { runs: arms(arm).length, toolCalls: sum(arms(arm), 'toolCalls'), workbenchCalls: sum(arms(arm), 'workbenchCalls'), toolErrors: sum(arms(arm), 'toolErrors'), compactions: sum(arms(arm), 'compactions') }]));
  const captured = records.filter((r) => r.routeCaptured);
  const dist = tally(captured.map((r) => `${r.route.provider}/${r.route.model}`));
  const modal = Object.keys(dist).sort((a, b) => dist[b] - dist[a])[0] ?? null;
  const expected = expectRoute ?? modal;
  const unexpectedRoutes = captured.filter((r) => `${r.route.provider}/${r.route.model}` !== expected).map((r) => ({ run: runKey(r), route: `${r.route.provider}/${r.route.model}` }));
  const routeNotCaptured = records.filter((r) => r.eventCount !== undefined && !r.routeCaptured).map(runKey);
  const nonFinal = records.filter(isOther).map((r) => ({ run: runKey(r), status: r.status, attempts: r.attempts ?? 1, error: r.error ?? null, quota: r.quotaSignal?.code ?? null }));
  const missing = plan.filter((p) => !by.has(runKey(p))).map(runKey);
  const anomalies = records.filter((r) => Number.isFinite(r.cliExitCode) && r.cliExitCode !== 0).map((r) => ({ run: runKey(r), exitCode: r.cliExitCode, status: r.status }));
  const usageFallback = records.filter((r) => r.usageSource && r.usageSource !== 'assistant/chunk').map(runKey);
  return {
    runId, generatedAt: new Date().toISOString(), status, budget, plannedRuns: plan.length, recordedRuns: records.length,
    passCounts, pairTally, perTask, meanWallMs,
    usage: { raw: usage.raw, compactionRaw: usage.compactionRaw, buckets: usage.buckets, mapping: usage.mapping, compactionMapping: usage.compactionMapping, unmapped: usage.unmapped, unobservedBuckets: usage.unobservedBuckets, ceilings: TOKEN_CEILINGS, authorizedDesign: AUTHORIZED_DESIGN, headroom: ceil.headroom, withinCeilings: ceil.ok },
    tools, routes: { expected, distribution: dist, unexpected: unexpectedRoutes, notCaptured: routeNotCaptured }, nonFinal, missing, anomalies, usageFallback, setup,
  };
}

const cell = (b) => (!b ? '—' : isPass(b) ? `✅ ${((b.wallMs ?? 0) / 1000).toFixed(0)}s` : isFail(b) ? '❌' : `⚠️ ${b.status}`);

export function renderSummaryMd(s) {
  const rounds = Object.keys(s.passCounts.A.rounds);
  const L = [`# Live paired benchmark — ${s.runId}`, '',
    `Status: **${s.status}** · planned ${s.plannedRuns} task-runs · recorded ${s.recordedRuns} · generated ${s.generatedAt}`, '',
    `Arm A = profile bench-a (dsh-base + dsh-headless) · Arm B = bench-b (+ ${WORKBENCH_BUNDLE}). Sequential, round-major, AB/BA alternating by round.`, '',
    '## Pass counts (arm × round)', '', '| Arm | ' + rounds.map((r) => `round ${r}`).join(' | ') + ' | total |', '|---|' + rounds.map(() => '---').join('|') + '|---|',
    ...ARMS.map((a) => `| ${a} | ` + rounds.map((r) => { const c = s.passCounts[a].rounds[r]; return `${c.passed}/${c.runs}${c.other ? ` (+${c.other} non-final)` : ''}`; }).join(' | ') + ` | ${s.passCounts[a].total.passed}/${s.passCounts[a].total.runs} (failed ${s.passCounts[a].total.failed}, non-final ${s.passCounts[a].total.other}) |`), '',
    `Pass = passed / recorded runs. Paired outcomes: ${Object.entries(s.pairTally).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'} (both = both arms pass, A/B = only that arm passes, neither = both fail, n/a = a side is non-final, incomplete = a record is missing).`, '',
    '## Per-task paired table', '', '| Task | ' + rounds.flatMap((r) => [`r${r} A`, `r${r} B`, `r${r} pair`]).join(' | ') + ' |', '|---|' + rounds.flatMap(() => ['---', '---', '---']).join('|') + '|',
    ...s.perTask.map((t) => `| ${t.task} ${t.title ?? ''} | ` + rounds.map((r) => `${cell(t.rounds[r].A)} | ${cell(t.rounds[r].B)} | ${t.rounds[r].pair}`).join(' | ') + ' |'), '',
    '## Wall time and tool calls', '', '| Arm | runs | mean wall (graded) | mean wall (passed) | toolCalls | workbench_context | toolErrors | compactions |', '|---|---|---|---|---|---|---|---|',
    ...ARMS.map((a) => `| ${a} | ${s.tools[a].runs} | ${s.meanWallMs[a].all === null ? 'n/a' : (s.meanWallMs[a].all / 1000).toFixed(1) + 's'} | ${s.meanWallMs[a].passed === null ? 'n/a' : (s.meanWallMs[a].passed / 1000).toFixed(1) + 's'} | ${fmt(s.tools[a].toolCalls)} | ${fmt(s.tools[a].workbenchCalls)} | ${fmt(s.tools[a].toolErrors)} | ${fmt(s.tools[a].compactions)} |`), '',
    '## Usage (spend guard)', '', '| Bucket | tokens (main + compaction) | hard ceiling | authorized design | headroom | raw keys observed |', '|---|---|---|---|---|---|',
    ...Object.keys(s.usage.buckets).map((b) => `| ${b} | ${fmt(s.usage.buckets[b])} | ${fmt(s.usage.ceilings[b])} | ${fmt(s.usage.authorizedDesign[b])} | ${fmt(s.usage.headroom[b])} | ${Object.keys(s.usage.mapping).filter((k) => s.usage.mapping[k] === b).join(', ') || '(no key observed)'} |`),
    ...(s.usage.unobservedBuckets.length ? ['', `⚠️ Not observed: no usage key mapped to ${s.usage.unobservedBuckets.join(', ')} in any record — the bucket total is a sum of nothing, not a measured zero.`] : []),
    ...(Object.keys(s.usage.unmapped).length ? ['', `⚠️ Unmapped usage keys (not in any bucket): ${JSON.stringify(s.usage.unmapped)}`] : []),
    ...(Object.keys(s.usage.compactionMapping).length ? ['', `Compaction usage keys: ${JSON.stringify(s.usage.compactionMapping)}; compaction raw totals ${JSON.stringify(s.usage.compactionRaw)}.`] : []),
    '', `Within ceilings: **${s.usage.withinCeilings ? 'yes' : 'NO'}**.`, '',
    '## Route distribution', '', '| provider/model | runs |', '|---|---|',
    ...Object.entries(s.routes.distribution).map(([k, v]) => `| ${k}${k === s.routes.expected ? ' (expected)' : ''} | ${v} |`),
    ...(s.routes.expected === null ? ['| (none captured) | 0 |'] : []),
    ...(s.routes.unexpected.length ? ['', `⚠️ ${s.routes.unexpected.length} run(s) used a route other than ${s.routes.expected}: ${s.routes.unexpected.map((u) => `${u.run} → ${u.route}`).join(', ')}`] : []),
    ...(s.routes.notCaptured.length ? ['', `⚠️ Route not captured (stored null, never invented): ${s.routes.notCaptured.join(', ')}`] : []),
    '', `Expected route = ${s.routes.expected ?? 'n/a'} (modal route unless --expect-route was given).`, '',
    '## Non-final statuses', '',
    ...(s.nonFinal.length ? s.nonFinal.map((n) => `- ${n.run}: **${n.status}** (attempt ${n.attempts})${n.quota ? ` quota=${n.quota}` : ''}${n.error ? ` — ${String(n.error).slice(0, 160)}` : ''}`) : ['- none']),
    ...(s.missing.length ? ['', 'Planned but not recorded: ' + s.missing.join(', ')] : []),
    ...(s.anomalies.length ? ['', 'Non-zero CLI exit codes: ' + s.anomalies.map((a) => `${a.run} (exit ${a.exitCode}, ${a.status})`).join(', ')] : []),
    ...(s.usageFallback.length ? ['', 'Usage read from assistant/message (no usage chunk seen): ' + s.usageFallback.join(', ')] : []),
    '', s.setup ? `Setup verified: bench-a ok=${s.setup.arms.A.ok}, bench-b ok=${s.setup.arms.B.ok}.` : '', '',
  ];
  return L.join('\n');
}

export function writeSummary(s) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const json = join(RESULTS_DIR, `${s.runId}-summary.json`), md = join(RESULTS_DIR, `${s.runId}-summary.md`);
  writeFileSync(json, JSON.stringify(s, null, 2) + '\n');
  writeFileSync(md, renderSummaryMd(s));
  return { json, md };
}

export function printSummaryBrief(s, log = console.log) {
  log(`\n== ${s.runId}: ${s.status} · recorded ${s.recordedRuns}/${s.plannedRuns}`);
  for (const a of ARMS) {
    const t = s.passCounts[a].total;
    log(`  arm ${a}: passed ${t.passed}/${t.runs} (failed ${t.failed}, non-final ${t.other}) · rounds ${Object.entries(s.passCounts[a].rounds).map(([r, c]) => `r${r} ${c.passed}/${c.runs}`).join(' ')} · mean wall ${s.meanWallMs[a].all === null ? 'n/a' : (s.meanWallMs[a].all / 1000).toFixed(1) + 's'} · toolCalls ${fmt(s.tools[a].toolCalls)} · workbench_context ${fmt(s.tools[a].workbenchCalls)}`);
  }
  log(`  pairs: ${Object.entries(s.pairTally).map(([k, v]) => `${k}=${v}`).join(', ') || 'n/a'}`);
  log(`  usage: ${Object.entries(s.usage.buckets).map(([b, v]) => `${b}=${fmt(v)} (${s.usage.unobservedBuckets.includes(b) ? 'no key observed' : 'ceiling ' + fmt(s.usage.ceilings[b])})`).join(' · ')} · mapping ${JSON.stringify(s.usage.mapping)}`);
  log(`  routes: ${Object.entries(s.routes.distribution).map(([k, v]) => `${k}=${v}`).join(', ') || 'none captured'}${s.routes.unexpected.length ? ` · WARNING unexpected: ${s.routes.unexpected.map((u) => u.run + '→' + u.route).join(', ')}` : ''}${s.routes.notCaptured.length ? ` · WARNING not captured: ${s.routes.notCaptured.join(', ')}` : ''}`);
  log(s.nonFinal.length || s.missing.length ? `  non-final: ${s.nonFinal.map((n) => `${n.run}=${n.status}`).join(', ') || 'none'}${s.missing.length ? ` · missing: ${s.missing.length}` : ''}` : '  non-final: none');
}
