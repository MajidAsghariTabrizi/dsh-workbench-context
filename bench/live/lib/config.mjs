// Fixed machine paths, protocol constants and CLI parsing for the live paired benchmark.
// Everything the runner writes lives under bench/live/ (ledger/ and results/ are gitignored).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)); // bench/live/lib
export const LIVE_DIR = resolve(HERE, '..');
export const REPO = resolve(LIVE_DIR, '..', '..');
export const LEDGER_DIR = join(LIVE_DIR, 'ledger');
export const RESULTS_DIR = join(LIVE_DIR, 'results');

// The REAL home: owner's model route and credentials are used in place, never copied.
export const DSH_HOME = process.env.LIVE_DSH_HOME || 'C:\Users\ma.asghari\.dsh';
export const DSH_BIN = process.env.LIVE_DSH_BIN || 'C:\Users\ma.asghari\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\lib\bin.js';
export const SUITE_ROOT = process.env.LIVE_SUITE_ROOT || 'D:\PycharmProjects\pythonProject\Benchmark\harness-evolve\bench30';
export const SUITE_RUNNER = join(SUITE_ROOT, 'runner.py');
export const SUITE_MANIFEST = join(SUITE_ROOT, 'manifest.json');
export const SUITE_CWD = resolve(SUITE_ROOT, '..', '..'); // README: run from the Benchmark root
export const WORKBENCH_TGZ = join(REPO, 'dist', 'dsh-workbench-0.1.0.tgz');

export const ARMS = ['A', 'B'];
export const BASE_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'];
export const profileName = (arm) => `bench-${arm.toLowerCase()}`;
export const profileDir = (arm) => join(DSH_HOME, 'profiles', profileName(arm));

// README, Evaluation protocol 1: "timeoutSeconds bounds the grader process, not the candidate
// session" — so the agent budget is the fixed default below, not the manifest value.
export const README_DEFINES_AGENT_BUDGET = false;
export const AGENT_TIMEOUT_MS = 300_000;
export const HARD_CAP_TIMEOUT_MS = 900_000;
export const MATERIALIZE_TIMEOUT_MS = 120_000;
export const GRADE_TIMEOUT_MS = 600_000;
export const SETUP_TIMEOUT_MS = 600_000;

// Quota: re-queue at most 2 more times in the same invocation, >= 10 minutes apart.
export const QUOTA_RETRY_LIMIT = 2;
export const QUOTA_SPACING_MS = 10 * 60_000;

// Spend guard. Hard ceilings are 1.25x the owner-authorized design estimate.
export const AUTHORIZED_DESIGN = { input: 5_600_000, cacheRead: 28_000_000, output: 2_000_000 };
export const TOKEN_CEILINGS = { input: 7_000_000, cacheRead: 35_000_000, output: 2_500_000 };

export const STATUSES = ['passed', 'failed', 'session_error', 'provider_quota', 'timeout', 'skipped'];
export const EXIT = { OK: 0, ERROR: 1, BUDGET_EXHAUSTED: 3 };

export const agentTimeoutMs = (task) => {
  const budget = README_DEFINES_AGENT_BUDGET ? Number(task.timeoutSeconds) * 1000 : AGENT_TIMEOUT_MS;
  return Math.min(HARD_CAP_TIMEOUT_MS, budget);
};

export function loadManifest() {
  const m = JSON.parse(readFileSync(SUITE_MANIFEST, 'utf8'));
  return m.tasks.map((t) => ({ ...t, id: String(t.id).padStart(2, '0') }));
}

export function defaultRunId(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `live-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

// Trial names must match runner.py: [a-zA-Z0-9_-]{1,48}; keep the run id short enough for "-r1-A".
export const RUN_ID_RE = /^[a-zA-Z0-9_-]{1,40}$/;
export const TRIAL_RE = /^[a-zA-Z0-9_-]{1,48}$/;
export const trialName = (runId, round, arm, suffix = '') => `${runId}-r${round}-${arm.toLowerCase()}${suffix}`;

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { args._.push(a); continue; }
    const key = a.slice(2);
    if (key === 'dry-run' || key === 'json' || key === 'pack') { args[key] = true; continue; }
    const v = argv[++i];
    if (v === undefined) throw new Error(`missing value for ${a}`);
    args[key] = v;
  }
  return args;
}

export function parseSelection(args, manifest) {
  const all = manifest.map((t) => t.id);
  const tasks = args.tasks ? args.tasks.split(',').map((s) => s.trim().padStart(2, '0')).filter(Boolean) : all;
  for (const t of tasks) if (!all.includes(t)) throw new Error(`unknown task ${t} (ids are ${all[0]}..${all.at(-1)})`);
  if (new Set(tasks).size !== tasks.length) throw new Error('duplicate task id in --tasks');
  tasks.sort((a, b) => all.indexOf(a) - all.indexOf(b)); // manifest order, whatever the selection order
  const rounds = args.rounds ? [...new Set(args.rounds.split(',').map((s) => Number(s.trim())))].sort((a, b) => a - b) : [1, 2, 3];
  for (const r of rounds) if (!Number.isInteger(r) || r < 1 || r > 3) throw new Error(`round must be 1..3, got ${r}`);
  const maxRuns = args['max-runs'] === undefined ? Infinity : Number(args['max-runs']);
  if (!Number.isInteger(maxRuns) || maxRuns < 1) throw new Error('--max-runs must be a positive integer');
  return { tasks, rounds, maxRuns };
}
