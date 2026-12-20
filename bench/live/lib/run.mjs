// The live loop: resume-aware sequential execution (one task-run at a time) with the spend guard,
// quota re-queue, and the dry-run pipeline proof. Every executed task-run becomes a ledger record.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_TIMEOUT_MS, ARMS, DSH_BIN, EXIT, HARD_CAP_TIMEOUT_MS, QUOTA_RETRY_LIMIT, QUOTA_SPACING_MS, REPO, SUITE_ROOT, TOKEN_CEILINGS, agentTimeoutMs, currentDefaultRoute, profileName, routeId, trialName } from './config.mjs';
import { buildPlan, isFinal, loadRecords, readRecord, runDir, writeAtomic, writeRecord } from './ledger.mjs';
import { checkCeilings, sumRunUsage } from './usage.mjs';
import { quotaSignal } from './quota.mjs';
import { findSessionLog, parseSessionLog, readSessionLog } from './session.mjs';
import { detectPython, dshEnv, runProcess, sleep } from './exec.mjs';
import { describeSetup, verifySetup } from './setup.mjs';
import { buildPrompt, grade, materialize, materializeFresh, overlayYaml } from './suite.mjs';
import { buildSummary, printSummaryBrief, writeSummary } from './summary.mjs';

export const runKey = (x) => `${x.task}-r${x.round}-${x.arm}`;

// One task-run: fresh worktree -> real dsh CLI (headless, arm profile, per-run overlay) -> grade.
export async function executeTaskRun({ item, runId, py, manifest, attempts }) {
  const task = manifest.find((t) => t.id === item.task);
  const rec = { task: item.task, title: task.title, category: task.category, round: item.round, arm: item.arm, armOrder: item.armOrder, positionInPair: item.positionInPair, orderPos: item.orderPos, attempts, startedAt: new Date().toISOString(), status: 'skipped', error: null, agentTimeoutMs: agentTimeoutMs(task) };
  const trial = trialName(runId, item.round, item.arm);
  rec.trial = trial;
  let mat;
  try { mat = await materialize(py, item.task, trial); }
  catch (e) { rec.error = e.message; rec.finishedAt = new Date().toISOString(); return rec; } // non-final: retried on resume
  rec.worktree = mat.worktree;
  const prompt = buildPrompt(mat);
  rec.promptChars = prompt.length;
  const stem = runKey(item);
  const sessionRoot = join(runDir(runId), 'sessions', stem);
  const overlay = join(runDir(runId), 'overlays', `${stem}.yml`);
  writeAtomic(overlay, overlayYaml(sessionRoot)); // UTF-8 without BOM
  rec.overlay = overlay;
  const r = await runProcess('node', [DSH_BIN, '--profile', profileName(item.arm), '--patch', overlay, prompt], { cwd: mat.worktree, env: dshEnv(), timeoutMs: rec.agentTimeoutMs });
  rec.wallMs = r.ms; rec.cliExitCode = r.code; rec.timedOut = r.timedOut; rec.stderrTail = r.stderr.trim().slice(-2000);
  if (r.spawnError) rec.error = `spawn failed: ${r.spawnError}`;
  const logPath = findSessionLog(sessionRoot);
  rec.sessionLog = logPath;
  const sess = parseSessionLog(readSessionLog(logPath));
  Object.assign(rec, {
    sessionId: sess.sessionId, route: { provider: sess.route.provider, model: sess.route.model, distinct: sess.distinctRoutes, perTurn: sess.perTurn }, routeCaptured: sess.routeCaptured,
    usage: sess.usage, usageSource: sess.usageSource, compactionUsage: sess.compactionUsage, compactions: sess.compactions,
    toolCalls: sess.toolCalls, workbenchCalls: sess.workbenchCalls, toolErrors: sess.toolErrors,
    finalText: (sess.finalText ?? r.stdout).trim().slice(0, 600), finalTextSource: sess.finalText !== null ? 'session-log' : 'stdout',
    eventCount: sess.eventCount, lastTurnEnd: sess.lastTurnEnd, retries: sess.errorSignals.length, quotaSignal: quotaSignal(sess, rec.stderrTail),
  });
  const completed = sess.lastTurnEnd?.kind === 'completed';
  if (r.timedOut) rec.status = 'timeout';
  else if (!completed && rec.quotaSignal) rec.status = 'provider_quota';
  else if (!completed) rec.status = 'session_error';
  // Grade exactly as the suite prescribes (runner.py grade = copy + stripped env + python -I -B).
  // Evidence for every run that reached a session; a quota run never started working, so it is not graded.
  if (!r.spawnError && rec.status !== 'provider_quota') rec.grade = await grade(py, item.task, trial);
  if (rec.status === 'skipped') rec.status = rec.grade?.status === 'PASS' ? 'passed' : rec.grade?.status === 'FAIL' ? 'failed' : 'session_error';
  if (rec.status === 'session_error') rec.error ??= describeError(rec, sess, r, logPath);
  rec.finishedAt = new Date().toISOString();
  return rec;
}

function describeError(rec, sess, r, logPath) {
  const g = rec.grade;
  if (g && g.status !== 'PASS' && g.status !== 'FAIL') return `grader ${g.status ?? 'exit ' + g.exitCode}: ${g.reason ?? g.stderrTail ?? ''}`.slice(0, 400);
  const te = sess.lastTurnEnd;
  return `turn/end kind=${te?.kind ?? 'none'}${te?.code ? ' code=' + te.code : ''}${te?.message ? ' (' + te.message.slice(0, 160) + ')' : ''} exit=${r.code}${logPath ? '' : ' (no session log found)'}`;
}

export function resultLine(rec, pos, total) {
  const tok = Object.keys(rec.usage ?? {}).length ? Object.entries(rec.usage).map(([k, v]) => `${k}=${v}`).join(',') : '(no usage keys)';
  return `[${pos}/${total}] ${rec.task} r${rec.round} ${rec.arm} ${rec.status.padEnd(14)} ${((rec.wallMs ?? 0) / 1000).toFixed(1).padStart(6)}s exit=${rec.cliExitCode} route=${rec.routeCaptured ? rec.route.provider + '/' + rec.route.model : 'n/a'} tools=${rec.toolCalls ?? 0} wb=${rec.workbenchCalls ?? 0} grade=${rec.grade?.status ?? '-'} tokens=${tok}${rec.error ? ' | ' + rec.error.slice(0, 160) : ''}`;
}

async function countdown(untilMs, label, log) {
  while (Date.now() < untilMs) {
    const left = untilMs - Date.now();
    log(`${label}: quota spacing — waiting ${Math.ceil(left / 1000)}s (until ${new Date(untilMs).toISOString()})`);
    await sleep(Math.min(60_000, left));
  }
}

// Pure pre-run gate, decided before anything is spawned: resume skip, spend-guard stop,
// quota spacing wait, --max-runs stop, or run (with the attempt number for quota re-queues).
export function gate({ existing, buckets, notBefore = 0, now = Date.now(), executed = 0, maxRuns = Infinity }) {
  if (isFinal(existing)) return { action: 'skip', reason: existing.status };
  const ceil = checkCeilings(buckets);
  if (!ceil.ok) return { action: 'budget', exceeded: ceil.exceeded, headroom: ceil.headroom };
  if (notBefore && now < notBefore) return { action: 'wait', ms: notBefore - now };
  if (executed >= maxRuns) return { action: 'max-runs' };
  return { action: 'run', attempts: (existing?.attempts ?? 0) + 1 };
}

export async function runLive({ runId, selection, manifest, dryRun = false, expectRoute = null, log = console.log }) {
  const allIds = manifest.map((t) => t.id);
  const plan = buildPlan(selection.tasks, selection.rounds, allIds);
  const py = await detectPython(log);
  log(`run-id ${runId} | tasks ${selection.tasks.length} (${selection.tasks[0]}..${selection.tasks.at(-1)}) | rounds ${selection.rounds.join(',')} | task-runs ${plan.length} | agent budget ${AGENT_TIMEOUT_MS / 1000}s per run (hard cap ${HARD_CAP_TIMEOUT_MS / 1000}s)`);
  log(`suite ${SUITE_ROOT}`);
  log('setup verification (--dump-config, no model call):');
  const setup = await verifySetup();
  log(describeSetup(setup));
  if (!setup.ok) {
    const bad = ARMS.filter((a) => !setup.arms[a].ok);
    throw new Error(`setup verification failed for ${bad.map(profileName).join(', ')} — run: node bench/live.mjs setup\n${bad.map((a) => setup.arms[a].error).filter(Boolean).join('\n')}`);
  }
  if (dryRun) return dryRunProof({ runId, selection, plan, py, setup, log });

  // Route guard. A headless run uses the owner's settings default model; nothing here may change it. The
  // operator names the authorized route explicitly, the default must already match before the first model
  // call, and any executed run on another route stops the whole invocation.
  if (!expectRoute) throw new Error('run requires --expect-route provider/model — the route the owner authorized for this benchmark');
  const current = routeId(currentDefaultRoute());
  log(`route guard: expected ${expectRoute}; settings default is ${current ?? '(no agent-default-model section)'}; every turn is checked`);
  if (current !== expectRoute) {
    log(`ROUTE MISMATCH: the settings default model is ${current ?? 'unset'}, not ${expectRoute} — nothing was executed. The owner switches the default model; this runner never edits settings.`);
    return EXIT.ROUTE_MISMATCH;
  }

  const queue = plan.map((p) => ({ ...p }));
  const total = allIds.length * 3 * 2;
  let executed = 0, budget = null, seq = 0, routeMismatch = null;
  while (queue.length) {
    const item = queue.shift();
    const k = runKey(item);
    const existing = readRecord(runId, item.task, item.round, item.arm); // fresh read: resume source of truth
    const spend = sumRunUsage(loadRecords(runId)); // every record of the run, before each task-run
    let g = gate({ existing, buckets: spend.buckets, notBefore: item.notBefore, executed, maxRuns: selection.maxRuns });
    if (g.action === 'skip') { log(`[${String(item.orderPos).padStart(3)}/${total}] ${k} skipped — record exists (${g.reason}, ${existing.startedAt})`); continue; }
    if (g.action === 'budget') {
      budget = { exceeded: g.exceeded, buckets: spend.buckets, ceilings: TOKEN_CEILINGS, stoppedBefore: k };
      log(`SPEND GUARD: ceiling exceeded for ${g.exceeded.join(', ')} before ${k}: ${JSON.stringify(spend.buckets)} — stopping`);
      break;
    }
    if (g.action === 'wait') { await countdown(item.notBefore, k, log); g = gate({ existing, buckets: spend.buckets, now: Date.now(), executed, maxRuns: selection.maxRuns }); }
    if (g.action === 'max-runs') { log(`--max-runs ${selection.maxRuns} reached; stopping before ${k} (${queue.length + 1} task-runs left for resume)`); break; }
    const rec = await executeTaskRun({ item, runId, py, manifest, attempts: g.attempts });
    writeRecord(runId, rec);
    executed++;
    const after = sumRunUsage(loadRecords(runId)).buckets;
    log(resultLine(rec, item.orderPos, total) + `  | run spend so far in=${after.input} cache=${after.cacheRead} out=${after.output}`);
    if (rec.routeCaptured && routeId(rec.route) !== expectRoute) {
      routeMismatch = { run: k, route: routeId(rec.route) };
      rec.status = 'route_mismatch';
      writeRecord(runId, rec);
      log(`ROUTE MISMATCH: ${k} ran on ${routeId(rec.route)}, not ${expectRoute} — stopping; this record is kept as evidence and is not final`);
      break;
    }
    if (rec.status === 'provider_quota' && rec.attempts <= QUOTA_RETRY_LIMIT) {
      const notBefore = Date.now() + QUOTA_SPACING_MS;
      queue.push({ ...item, notBefore });
      log(`  quota (${rec.quotaSignal?.code ?? rec.quotaSignal?.source ?? 'signal'}): re-queued ${k} at the back of the queue (attempt ${rec.attempts + 1} of ${QUOTA_RETRY_LIMIT + 1}), not before ${new Date(notBefore).toISOString()}`);
    } else if (rec.status === 'provider_quota') log(`  quota: retry limit (${QUOTA_RETRY_LIMIT + 1} attempts) reached for ${k}; left as provider_quota — re-run the same command later to retry`);
  }
  const summary = buildSummary({ runId, plan, manifest, records: loadRecords(runId), setup, status: routeMismatch ? 'route_mismatch' : budget ? 'budget_exhausted' : 'ok', expectRoute, budget });
  if (routeMismatch) summary.routeMismatch = routeMismatch;
  const out = writeSummary(summary);
  log(`\nexecuted ${executed} task-run(s) this invocation; ${summary.missing.length} planned run(s) still without a record`);
  log(`summary written: ${out.json}\n              ${out.md}`);
  printSummaryBrief(summary, log);
  return routeMismatch ? EXIT.ROUTE_MISMATCH : budget ? EXIT.BUDGET_EXHAUSTED : EXIT.OK;
}

// --dry-run: setup verification, one untouched worktree graded through the exact grader path, the
// overlay composed through --dump-config, the full plan, and a ledger skeleton. No model call.
async function dryRunProof({ runId, selection, plan, py, setup, log }) {
  const task = selection.tasks[0];
  const validation = JSON.parse(readFileSync(join(SUITE_ROOT, 'validation.json'), 'utf8'));
  const expected = validation.results.find((r) => r.id === task)?.baseline?.status ?? null;
  log(`\n[dry-run] baseline: materialize an UNTOUCHED worktree for task ${task}, then grade it via runner.py (suite validation baseline: ${expected})`);
  const { trial, mat } = await materializeFresh(py, task, `${runId}-dry-${task}`);
  const g = await grade(py, task, trial);
  const baselineOk = g.status === expected;
  log(`  trial ${trial}`);
  log(`  worktree ${mat.worktree}`);
  log(`  grade -> ${g.status}${g.reason ? ` (${g.reason})` : ''} exit=${g.exitCode} ${g.ms}ms | ${baselineOk ? 'OK' : 'MISMATCH'}`);

  const overlay = join(runDir(runId), 'overlays', `dry-${task}.yml`);
  writeAtomic(overlay, overlayYaml(join(runDir(runId), 'sessions', `dry-${task}`)));
  const od = await runProcess('node', [DSH_BIN, '--profile', profileName('B'), '--patch', overlay, '--dump-config'], { cwd: REPO, env: dshEnv(), timeoutMs: 120_000 });
  const checks = { 'session-title-llm disabled': rowHas(od.stdout, 'session-title-llm', 'disabled: true'), 'compression none': rowHas(od.stdout, 'session-persistence-jsonl', 'compression: none'), 'packChunks false': rowHas(od.stdout, 'session-persistence-jsonl', 'packChunks: false') };
  const overlayOk = od.code === 0 && Object.values(checks).every(Boolean);
  log(`  overlay -> bench-b --patch --dump-config exit=${od.code} ${Object.entries(checks).map(([k, v]) => `${k}=${v}`).join(' ')} | ${overlayOk ? 'OK' : 'FAIL'}${overlayOk ? '' : '\n' + od.stderr.slice(-600)}`);

  // Boot proof: compose is not boot. --help boots the whole bench-b profile (every plugin, the
  // overlay included) and exits before any session exists — no prompt, so no model call.
  const boot = await runProcess('node', [DSH_BIN, '--profile', profileName('B'), '--patch', overlay, '--help'], { cwd: mat.worktree, env: dshEnv(), timeoutMs: 120_000 });
  const bootOk = boot.code === 0 && /Usage: dsh --profile headless/.test(boot.stdout + boot.stderr);
  log(`  boot -> bench-b --patch --help in the dry worktree: exit=${boot.code} ${boot.ms}ms | ${bootOk ? 'OK (profile + overlay + plugin boot; this overhead is inside every wallMs)' : 'FAIL' + (bootOk ? '' : '\n' + boot.stderr.slice(-600))}`);

  const existing = new Map(loadRecords(runId).map((r) => [runKey(r), r.status]));
  log(`\n[dry-run] execution plan: ${plan.length} task-runs, sequential, round-major, arm order AB/BA alternating by round`);
  plan.forEach((p, i) => log(`${String(i + 1).padStart(3)}  ${p.task} r${p.round} ${p.arm}  ${p.armOrder} pair-pos ${p.positionInPair} matrix-pos ${String(p.orderPos).padStart(3)}${existing.has(runKey(p)) ? `  record=${existing.get(runKey(p))}` : ''}`));
  const skeleton = { runId, createdAt: new Date().toISOString(), dryRun: true, modelCalls: 0, setup, baseline: { task, trial, worktree: mat.worktree, grade: g, expected, ok: baselineOk }, overlayCheck: { overlay, exitCode: od.code, checks, ok: overlayOk }, bootCheck: { exitCode: boot.code, ms: boot.ms, ok: bootOk }, selection, agentTimeoutMs: AGENT_TIMEOUT_MS, hardCapTimeoutMs: HARD_CAP_TIMEOUT_MS, tokenCeilings: TOKEN_CEILINGS, plan: plan.map((p, i) => ({ seq: i + 1, ...p, record: existing.get(runKey(p)) ?? null })) };
  const skeletonPath = join(runDir(runId), 'plan.json');
  writeAtomic(skeletonPath, JSON.stringify(skeleton, null, 2) + '\n');
  log(`\n[dry-run] ledger skeleton written: ${skeletonPath}`);
  log('[dry-run] NO model call was made (dsh was never spawned with a prompt).');
  const ok = setup.ok && baselineOk && overlayOk && bootOk;
  if (!ok) log(`[dry-run] FAILED: setup=${setup.ok} baseline=${baselineOk} overlay=${overlayOk} boot=${bootOk}`);
  return ok ? EXIT.OK : EXIT.ERROR;
}

function rowHas(dump, id, needle) {
  const lines = dump.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^\\s*-?\\s*id: ${id}\\s*$`).test(l));
  if (start < 0) return false;
  let end = lines.findIndex((l, i) => i > start && /^\s*-?\s*id:|^# ==/.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start, end).join('\n').includes(needle);
}
