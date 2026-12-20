// Ledger: one JSON record per task-run, written atomically; resume skips final records.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LEDGER_DIR, STATUSES } from './config.mjs';

export const RECORD_RE = /^(\d{2})-r([1-3])-([AB])\.json$/;
// provider_quota and skipped are never final: a later invocation re-runs them.
export const FINAL_STATUSES = new Set(['passed', 'failed', 'session_error', 'timeout']);
export const isFinal = (rec) => !!rec && FINAL_STATUSES.has(rec.status);

let ledgerRoot = LEDGER_DIR;
export const useLedgerRoot = (dir) => { ledgerRoot = dir; }; // tests point this at a temp dir
export const runDir = (runId) => join(ledgerRoot, runId);
export const recordName = (task, round, arm) => `${task}-r${round}-${arm}.json`;
export const recordPath = (runId, task, round, arm) => join(runDir(runId), recordName(task, round, arm));

// tmp + rename: a reader never sees a half-written record. Node writes UTF-8 without BOM.
export function writeAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

export const writeRecord = (runId, rec) => writeAtomic(recordPath(runId, rec.task, rec.round, rec.arm), JSON.stringify(rec, null, 2) + '\n');

export function readRecord(runId, task, round, arm) {
  const p = recordPath(runId, task, round, arm);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, 'utf8'));
}

export function loadRecords(runId) {
  const dir = runDir(runId);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const m = RECORD_RE.exec(name);
    if (!m) continue; // plan.json, overlays/, sessions/ … are not records
    try {
      const rec = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (STATUSES.includes(rec.status) && rec.task === m[1] && rec.round === Number(m[2]) && rec.arm === m[3]) out.push(rec);
      else console.warn(`ledger: ignoring malformed record ${name}`);
    } catch (e) { console.warn(`ledger: ignoring unreadable record ${name}: ${e.message}`); }
  }
  return out;
}

// Round-major: each round is a complete pass over the selected tasks, so a partial invocation
// still yields a complete paired comparison at every round boundary. Rounds alternate arm order.
export const armOrderFor = (round) => (round % 2 === 1 ? ['A', 'B'] : ['B', 'A']);
export function buildPlan(tasks, rounds, allTaskIds = tasks) {
  const plan = [];
  for (const round of rounds) {
    const arms = armOrderFor(round);
    for (const task of tasks) arms.forEach((arm, i) => plan.push({
      task, round, arm, armOrder: arms.join(''), positionInPair: i + 1,
      // Stable position in the full 30x3x2 matrix, independent of --tasks/--rounds selection.
      orderPos: ((round - 1) * allTaskIds.length + allTaskIds.indexOf(task)) * 2 + i + 1,
    }));
  }
  return plan;
}
