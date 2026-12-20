import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_TIMEOUT_MS, HARD_CAP_TIMEOUT_MS, PKG, TOKEN_CEILINGS, WORKBENCH_BUNDLE, WORKBENCH_TOOL, WORKBENCH_TGZ, defaultRunId, parseSelection, trialName, agentTimeoutMs } from '../bench/live/lib/config.mjs';
import { WORKBENCH_ROW_RE, workbenchRowRe } from '../bench/live/lib/setup.mjs';
import { buildPlan, isFinal, loadRecords, readRecord, recordPath, runDir, useLedgerRoot, writeAtomic, writeRecord } from '../bench/live/lib/ledger.mjs';
import { addUsage, bucketFor, bucketTotals, checkCeilings, sumRunUsage } from '../bench/live/lib/usage.mjs';
import { detectQuota, quotaSignal } from '../bench/live/lib/quota.mjs';
import { findSessionLog, parseSessionLog, readSessionLog } from '../bench/live/lib/session.mjs';
import { currentDefaultRoute, routeId } from '../bench/live/lib/config.mjs';
import { zstdCompressSync } from 'node:zlib';
import { buildPrompt, overlayYaml } from '../bench/live/lib/suite.mjs';
import { buildSummary, pairOutcome, renderSummaryMd } from '../bench/live/lib/summary.mjs';
import { gate } from '../bench/live/lib/run.mjs';

const manifest = Array.from({ length: 30 }, (_, i) => ({ id: String(i + 1).padStart(2, '0'), title: 't' + (i + 1), timeoutSeconds: 25 }));
const tmp = mkdtempSync(join(tmpdir(), 'live-runner-'));
useLedgerRoot(tmp);
test.after(() => rmSync(tmp, { recursive: true, force: true }));

test('names: the plugin under test is dsh-workbench-context (owner rename), tool workbench_context, row regex exact', () => {
  assert.equal(WORKBENCH_BUNDLE, PKG.name, 'bundle id is derived from the repo package.json name');
  assert.equal(WORKBENCH_BUNDLE, 'dsh-workbench-context', 'pinned by owner decision — update here if renamed again');
  assert.ok(WORKBENCH_TGZ.endsWith(join('dist', 'dsh-workbench-context-0.1.0.tgz')), WORKBENCH_TGZ); // native separator: passes on Linux CI and Windows
  assert.equal(WORKBENCH_TOOL, 'workbench_context');
  for (const row of ['- id: dsh-workbench-context', '  - id: dsh-workbench-context  ', '- id: dsh-workbench-context\n  name: x']) assert.match(row, WORKBENCH_ROW_RE, JSON.stringify(row));
  for (const row of ['- id: dsh-workbench', '- id: dsh-workbench-context-x', '- id: x-dsh-workbench-context', '- id: dsh-workbench-contextual', 'name: dsh-workbench-context']) assert.doesNotMatch(row, WORKBENCH_ROW_RE, JSON.stringify(row));
  assert.match('- id: a.b+c', workbenchRowRe('a.b+c'), 'regex metacharacters in a name are escaped');
});

test('ledger: records are written atomically, read back, and resume skips only final statuses', () => {
  const runId = 'live-test';
  const rec = { task: '01', round: 1, arm: 'A', status: 'passed', usage: { inputTokens: 10 } };
  writeRecord(runId, rec);
  const dir = runDir(runId);
  assert.deepEqual(readdirSync(dir), ['01-r1-A.json'], 'no tmp file is left behind');
  assert.equal(readRecord(runId, '01', 1, 'A').status, 'passed');
  assert.equal(readFileSync(recordPath(runId, '01', 1, 'A'))[0], 0x7b, 'JSON starts with "{" (0x7b) — no BOM');
  // second write replaces the first (tmp + rename over an existing file works on Windows)
  writeRecord(runId, { ...rec, status: 'failed' });
  assert.equal(loadRecords(runId)[0].status, 'failed');
  // non-record files in the run dir are ignored; malformed records are skipped, not fatal
  writeAtomic(join(dir, 'plan.json'), '{"dryRun":true}');
  mkdirSync(join(dir, 'overlays'), { recursive: true });
  writeAtomic(join(dir, 'overlays', '01-r1-A.ymlm'), 'x');
  writeAtomic(join(dir, '02-r1-B.json'), '{not json');
  writeAtomic(join(dir, '03-r1-B.json'), JSON.stringify({ task: '03', round: 1, arm: 'B', status: 'bogus' }));
  const quiet = console.warn; console.warn = () => {};
  try { assert.equal(loadRecords(runId).length, 1, 'only the one valid record counts'); } finally { console.warn = quiet; }
  assert.deepEqual(loadRecords('nope'), []);
  for (const s of ['passed', 'failed', 'session_error', 'timeout']) assert.equal(isFinal({ status: s }), true, s + ' is final');
  for (const s of ['provider_quota', 'skipped']) assert.equal(isFinal({ status: s }), false, s + ' is re-run on resume');
  assert.equal(isFinal(null), false);
});

test('ordering: round-major plan, AB/BA reversal per round, stable matrix positions, 180 runs', () => {
  const ids = manifest.map((t) => t.id);
  const plan = buildPlan(ids, [1, 2, 3], ids);
  assert.equal(plan.length, 180);
  assert.deepEqual(plan.slice(0, 3).map((p) => `${p.task} r${p.round} ${p.arm}`), ['01 r1 A', '01 r1 B', '02 r1 A'], 'round 1 is A then B');
  assert.ok(plan.slice(0, 60).every((p) => p.round === 1), 'a whole round completes before the next starts');
  assert.deepEqual(plan.slice(60, 63).map((p) => `${p.task} r${p.round} ${p.arm}`), ['01 r2 B', '01 r2 A', '02 r2 B'], 'round 2 reverses to B then A');
  assert.deepEqual(plan.slice(120, 122).map((p) => `${p.task} r${p.round} ${p.arm}`), ['01 r3 A', '01 r3 B'], 'round 3 is A then B again');
  assert.equal(plan.at(-1).orderPos, 180);
  // a partial selection keeps the same matrix positions as the full plan
  const partial = buildPlan(['05', '17'], [2], ids);
  // ((round-1)*30 + taskIndex)*2 + pair position: 05 -> (30+4)*2+1 = 69, 17 -> (30+16)*2+1 = 93
  assert.deepEqual(partial.map((p) => [p.task, p.round, p.arm, p.orderPos]), [['05', 2, 'B', 69], ['05', 2, 'A', 70], ['17', 2, 'B', 93], ['17', 2, 'A', 94]]);
});

test('selection: tasks fall back to manifest order, rounds are validated, --max-runs defaults to unlimited', () => {
  const s = parseSelection({ tasks: '3,17,1', rounds: '2,1' }, manifest);
  assert.deepEqual(s.tasks, ['01', '03', '17']);
  assert.deepEqual(s.rounds, [1, 2]);
  assert.equal(s.maxRuns, Infinity);
  assert.equal(parseSelection({ 'max-runs': '2' }, manifest).maxRuns, 2);
  assert.throws(() => parseSelection({ rounds: '4' }, manifest), /1..3/);
  assert.throws(() => parseSelection({ tasks: '31' }, manifest), /unknown task/);
  assert.throws(() => parseSelection({ tasks: '01,01' }, manifest), /duplicate/);
  assert.throws(() => parseSelection({ 'max-runs': '0' }, manifest), /positive integer/);
  assert.deepEqual(parseSelection({}, manifest).tasks.length, 30);
  assert.match(defaultRunId(), /^live-\d{8}-\d{6}$/);
  assert.equal(agentTimeoutMs({ timeoutSeconds: 25 }), AGENT_TIMEOUT_MS, 'README: timeoutSeconds bounds the grader, not the agent');
  assert.ok(AGENT_TIMEOUT_MS <= HARD_CAP_TIMEOUT_MS);
  assert.ok(trialName('live-20261220-152112', 1, 'A').length <= 48);
});

test('usage: raw keys map to buckets by substring, cache-read wins over input, unknown keys are reported', () => {
  assert.equal(bucketFor('inputTokens'), 'input');
  assert.equal(bucketFor('prompt_tokens'), 'input');
  assert.equal(bucketFor('cacheReadTokens'), 'cacheRead');
  assert.equal(bucketFor('cached_input_tokens'), 'cacheRead', 'checked before input');
  assert.equal(bucketFor('outputTokens'), 'output');
  assert.equal(bucketFor('completionTokens'), 'output');
  assert.equal(bucketFor('totalTokens'), null);
  const t = addUsage(addUsage({}, { inputTokens: 10, outputTokens: 2, note: 'x', bad: NaN }), { inputTokens: 5, cacheReadTokens: 7 });
  assert.deepEqual(t, { inputTokens: 15, outputTokens: 2, cacheReadTokens: 7 });
  const b = bucketTotals(t);
  assert.deepEqual(b.buckets, { input: 15, cacheRead: 7, output: 2 });
  assert.deepEqual(b.mapping, { inputTokens: 'input', outputTokens: 'output', cacheReadTokens: 'cacheRead' });
  assert.deepEqual(b.unmapped, {});
  assert.deepEqual(bucketTotals({ inputTokens: 1 }).unobservedBuckets, ['cacheRead', 'output'], 'an unobserved bucket is named, not zero-filled');
  assert.deepEqual(bucketTotals({ totalTokens: 3 }).unmapped, { totalTokens: 3 });
  const run = sumRunUsage([{ usage: { inputTokens: 100 }, compactionUsage: { inputTokens: 20, cacheReadTokens: 1 } }, { usage: { outputTokens: 4 } }, {}]);
  assert.deepEqual(run.buckets, { input: 120, cacheRead: 1, output: 4 });
  assert.deepEqual(run.unobservedBuckets, []);
  assert.equal(checkCeilings(run.buckets).ok, true);
  assert.deepEqual(checkCeilings({ ...run.buckets, output: TOKEN_CEILINGS.output + 1 }), { ok: false, exceeded: ['output'], headroom: { input: TOKEN_CEILINGS.input - 120, cacheRead: TOKEN_CEILINGS.cacheRead - 1, output: -1 } });
});

test('quota: 429 / rate-limit / quota phrases match; auth and server failures do not', () => {
  for (const s of ['OpenAI API error (429 status code)', 'RATE_LIMIT', 'Rate limit reached for requests', 'insufficient_quota', 'too many requests', 'code=QUOTA']) assert.equal(detectQuota(s), true, s);
  for (const s of ['OpenAI API error (401 status code)', 'code=AUTH', 'Missing environment variable: SNPX_API_KEY', 'protected file: answer.json', 'turn/end kind=completed', '']) assert.equal(detectQuota(s), false, s);
  const sess = { errorSignals: [{ source: 'llm/retry', code: 'AUTH', message: 'OpenAI API error (401 status code)' }], lastTurnEnd: { source: 'turn/end', kind: 'error', code: 'RATE_LIMIT', message: 'Rate limit reached' } };
  assert.deepEqual(quotaSignal(sess), { source: 'turn/end', code: 'RATE_LIMIT', message: 'Rate limit reached' });
  const ok = { errorSignals: [], lastTurnEnd: { kind: 'completed' } };
  assert.equal(quotaSignal(ok), null);
  assert.equal(quotaSignal(ok, 'python: fine'), null);
  assert.deepEqual(quotaSignal(ok, 'HTTP 429 Too Many Requests'), { source: 'stderr', code: null, message: 'HTTP 429 Too Many Requests' });
});

test('overlay: a YAML top-level array starting literally with "- id:", forward-slashed root, no model rows', () => {
  const y = overlayYaml(join('D:\\x', 'ledger', 'live-1', 'sessions', '01-r1-A'));
  assert.ok(y.startsWith('- id:'), 'must literally start with "- id:"');
  assert.match(y, /root: 'D:\/x\/ledger\/live-1\/sessions\/01-r1-A'/);
  assert.match(y, /compression: none/);
  assert.match(y, /packChunks: false/);
  assert.match(y, /- id: session-title-llm\n  disabled: true/);
  assert.doesNotMatch(y, /provider|model/);
  writeAtomic(join(tmp, 'o.yml'), y);
  const bytes = readFileSync(join(tmp, 'o.yml'));
  assert.equal(bytes[0], 0x2d, 'no BOM');
  const prompt = buildPrompt({ worktree: join('D:', 'w'), prompt: 'Do it.', allowedOperations: ['Read', 'Write only: answer.json'] });
  assert.match(prompt, /Task: Do it\./);
  assert.match(prompt, /Allowed operations: Read \| Write only: answer.json/);
  assert.doesNotMatch(prompt, /workbench/);
});

test('session: parses the observed rc.7 shapes — usage, per-step route, tools, final text, turn end', () => {
  const ev = (type, data, seq = 1) => JSON.stringify({ type, seq, time: 1700000000000 + seq, data });
  const log = [
    JSON.stringify({ type: 'session', version: 1, id: 's-1', createdAt: 1, cwd: 'D:\\w', delegationDepth: 0, agentPreset: 'headless' }),
    ev('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'usage', usage: { inputTokens: 17062, outputTokens: 112 } } }),
    ev('tool/call', { turn: 1, step: 1, callId: 'c1', name: 'workbench_context', arguments: '{"anchor":"a.ts"}' }, 2),
    ev('tool/result', { turn: 1, step: 1, message: { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', content: [{ type: 'text', text: 'x' }], isError: false }] } }, 3),
    ev('tool/call', { turn: 1, step: 2, callId: 'c2', name: 'read', arguments: '{"file_path":"a.ts"}' }, 4),
    ev('tool/result', { turn: 1, step: 2, message: { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c2', content: [], isError: true }] } }, 5),
    ev('assistant/chunk', { turn: 1, step: 2, chunk: { type: 'usage', usage: { inputTokens: 5175, outputTokens: 67, cacheReadTokens: 13760 } } }, 6),
    ev('assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'first' }], source: { kind: 'llm', provider: 'zai', model: 'glm-5.3' } }, usage: { inputTokens: 17062, outputTokens: 112 } }, 7),
    ev('assistant/message', { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'r' }, { type: 'text', text: 'final answer' }], source: { kind: 'llm', provider: 'zai', model: 'glm-5.3' } } }, 8),
    ev('compaction/summary', { provider: 'zai', model: 'glm-5.3-flash', usage: { inputTokens: 300, outputTokens: 20, cacheReadTokens: 50 } }, 9),
    ev('turn/end', { turn: 1, reason: { kind: 'completed' } }, 10),
    '{torn last line',
  ].join('\n');
  const s = parseSessionLog(log);
  assert.equal(s.sessionId, 's-1');
  assert.deepEqual(s.usage, { inputTokens: 22237, outputTokens: 179, cacheReadTokens: 13760 }, 'usage is summed once per usage chunk');
  assert.equal(s.usageSource, 'assistant/chunk');
  assert.deepEqual(s.compactionUsage, { inputTokens: 300, outputTokens: 20, cacheReadTokens: 50 });
  assert.equal(s.routeCaptured, true);
  assert.deepEqual(s.route, { provider: 'zai', model: 'glm-5.3' });
  assert.equal(s.perTurn.length, 2);
  assert.deepEqual(s.perTurn[1], { turn: 1, step: 2, provider: 'zai', model: 'glm-5.3' });
  assert.equal(s.toolCalls, 2);
  assert.equal(s.workbenchCalls, 1);
  assert.equal(s.toolErrors, 1);
  assert.equal(s.finalText, 'final answer');
  assert.equal(s.lastTurnEnd.kind, 'completed');
  assert.equal(s.eventCount, 11);
  // fallback: no assistant/message, route from request/context; then nothing at all -> null, never invented
  const fb = parseSessionLog([ev('request/context', { provider: 'p', model: 'm', contextWindow: 1 }), ev('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'AUTH', message: 'no' } } }, 2)].join('\n'));
  assert.deepEqual(fb.route, { provider: 'p', model: 'm' });
  assert.equal(fb.routeCaptured, true);
  assert.equal(fb.lastTurnEnd.code, 'AUTH');
  assert.equal(fb.usageSource, 'assistant/chunk');
  const none = parseSessionLog('');
  assert.equal(none.routeCaptured, false);
  assert.deepEqual(none.route, { provider: null, model: null });
  assert.equal(none.finalText, null);
  // a session dir is searched recursively for session[.vN].jsonl[.zstd]; a zstd log is found and decoded
  mkdirSync(join(tmp, 'sess', '--D-w--', 'session-1'), { recursive: true });
  const z = join(tmp, 'sess', '--D-w--', 'session-1', 'session.v4.jsonl.zstd');
  writeFileSync(z, zstdCompressSync(Buffer.from('{"type":"session"}\n')));
  const found = findSessionLog(join(tmp, 'sess'));
  assert.ok(found && found.endsWith('session.v4.jsonl.zstd'), 'zstd log is discovered: ' + found);
  assert.equal(readSessionLog(found), '{"type":"session"}\n');
  writeFileSync(z, 'x'); // corrupt frame must not throw
  assert.equal(readSessionLog(z), '');
  writeFileSync(join(tmp, 'sess', '--D-w--', 'session-1', 'session.jsonl'), '{}');
  assert.ok(findSessionLog(join(tmp, 'sess')).endsWith('session.jsonl'));
  assert.equal(findSessionLog(join(tmp, 'missing')), null);
  // the route guard reads only the provider/model ids of the settings default
  const home = join(tmp, 'home'); mkdirSync(home);
  writeFileSync(join(home, 'settings.yaml'), 'ui-theme: dark\nagent-default-model:\n  provider: zai\n  model: glm-5.4\nllm-pi-ai:\n  providers:\n    zai:\n      models:\n        - id: glm-5.4\n');
  assert.equal(routeId(currentDefaultRoute(home)), 'zai/glm-5.4');
  writeFileSync(join(home, 'settings.yaml'), 'ui-theme: dark\n');
  assert.equal(currentDefaultRoute(home), null, 'no section -> null, never a guessed route');
});

test('gate: resume skips final records; the spend guard stops before any spawn; quota spacing waits; --max-runs stops', () => {
  const under = { input: 1, cacheRead: 1, output: 1 };
  assert.deepEqual(gate({ existing: { status: 'passed' }, buckets: under }), { action: 'skip', reason: 'passed' });
  assert.deepEqual(gate({ existing: { status: 'timeout' }, buckets: under }), { action: 'skip', reason: 'timeout' });
  assert.deepEqual(gate({ existing: { status: 'provider_quota', attempts: 1 }, buckets: under }), { action: 'run', attempts: 2 }, 'quota is never final; the next attempt number is carried');
  assert.deepEqual(gate({ existing: null, buckets: under }), { action: 'run', attempts: 1 });
  const over = gate({ existing: null, buckets: { input: TOKEN_CEILINGS.input, cacheRead: TOKEN_CEILINGS.cacheRead, output: TOKEN_CEILINGS.output + 1 } });
  assert.equal(over.action, 'budget');
  assert.deepEqual(over.exceeded, ['output']);
  assert.equal(over.headroom.input, 0, 'exactly at the ceiling is allowed');
  assert.deepEqual(gate({ existing: { status: 'provider_quota' }, buckets: under, notBefore: 1_000, now: 5 }), { action: 'wait', ms: 995 });
  assert.equal(gate({ existing: { status: 'provider_quota' }, buckets: under, notBefore: 1_000, now: 1_000 }).action, 'run', 'spacing satisfied at the boundary');
  assert.deepEqual(gate({ existing: null, buckets: under, executed: 1, maxRuns: 1 }), { action: 'max-runs' });
  assert.equal(gate({ existing: null, buckets: under, executed: 0, maxRuns: 1 }).action, 'run');
  assert.equal(gate({ existing: { status: 'passed' }, buckets: { output: 1e9 }, executed: 9, maxRuns: 1 }).action, 'skip', 'resume skip is decided before the guard');
});

test('summary: paired outcomes, pass counts, route warnings, non-final and missing runs', () => {
  const ids = manifest.map((t) => t.id);
  const plan = buildPlan(['01', '02'], [1, 2], ids);
  const r = (task, round, arm, status, extra = {}) => ({ task, round, arm, status, wallMs: 1000, usage: { inputTokens: 10, outputTokens: 1 }, routeCaptured: true, route: { provider: 'p', model: 'm' }, toolCalls: 1, workbenchCalls: arm === 'B' ? 1 : 0, cliExitCode: 0, eventCount: 3, ...extra });
  const records = [r('01', 1, 'A', 'passed'), r('01', 1, 'B', 'failed'), r('02', 1, 'A', 'timeout', { routeCaptured: false, route: { provider: null, model: null } }), r('02', 1, 'B', 'passed', { route: { provider: 'other', model: 'x' } }), r('01', 2, 'B', 'provider_quota', { eventCount: 0 }), r('01', 2, 'A', 'failed')];
  const s = buildSummary({ runId: 'live-test', plan, manifest, records, expectRoute: 'p/m' });
  assert.equal(s.plannedRuns, 8);
  assert.equal(s.recordedRuns, 6);
  assert.deepEqual(s.passCounts.A.rounds['1'], { passed: 1, failed: 0, other: 1, runs: 2 });
  assert.equal(s.passCounts.B.total.passed, 1);
  assert.equal(s.perTask[0].rounds['1'].pair, 'A');
  assert.equal(s.perTask[1].rounds['1'].pair, 'n/a', 'a non-final side makes the pair n/a');
  assert.equal(s.perTask[0].rounds['2'].pair, 'n/a');
  assert.equal(pairOutcome(null, { status: 'passed' }), 'incomplete');
  assert.equal(pairOutcome({ status: 'failed' }, { status: 'failed' }), 'neither');
  assert.equal(pairOutcome({ status: 'passed' }, { status: 'passed' }), 'both');
  assert.deepEqual(s.missing, ['02-r2-B', '02-r2-A']);
  assert.deepEqual(s.nonFinal.map((n) => n.run + ':' + n.status), ['02-r1-A:timeout', '01-r2-B:provider_quota']);
  assert.deepEqual(s.routes.unexpected, [{ run: '02-r1-B', route: 'other/x' }]);
  assert.deepEqual(s.routes.notCaptured, ['02-r1-A']);
  assert.deepEqual(s.tools.A.workbenchCalls, 0);
  assert.equal(s.tools.B.workbenchCalls, 3, 'summed over every B record (3 in this fixture)');
  assert.deepEqual(s.usage.mapping, { inputTokens: 'input', outputTokens: 'output' });
  assert.deepEqual(s.usage.unobservedBuckets, ['cacheRead']);
  assert.equal(s.usage.withinCeilings, true);
  const md = renderSummaryMd(s);
  assert.match(md, /Not observed: no usage key mapped to cacheRead/);
  assert.match(md, /used a route other than p\/m/);
  assert.match(md, /Route not captured/);
  assert.match(md, /01-r2-B: \*\*provider_quota\*\*/);
  assert.match(md, /Planned but not recorded: 02-r2-B, 02-r2-A/);
});
