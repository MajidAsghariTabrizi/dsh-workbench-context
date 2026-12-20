// Fixed machine paths, protocol constants and CLI parsing for the live paired benchmark.
// Everything the runner writes lives under bench/live/ (ledger/ and results/ are gitignored).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)); // bench/live/lib
export const LIVE_DIR = resolve(HERE, '..');
export const REPO = resolve(LIVE_DIR, '..', '..');
export const LEDGER_DIR = join(LIVE_DIR, 'ledger');
export const RESULTS_DIR = join(LIVE_DIR, 'results');

// Three inputs come from the operator's environment. Nothing here is machine-specific and the
// live trial is never part of the published package:
//   LIVE_DSH_HOME   the DSH home whose default model route and credentials are used IN PLACE (never copied)
//   LIVE_DSH_BIN    the dsh CLI entry (lib/bin.js of the installed @deepseek-ai/dsh package)
//   LIVE_SUITE_ROOT a private task suite holding runner.py, manifest.json and validation.json
// Every command that needs one of them calls requireLive(), which fails early with the exact
// variable to set instead of a path that only exists on one machine.
export const DSH_HOME = process.env.LIVE_DSH_HOME || join(homedir(), '.dsh');
export const DSH_BIN = process.env.LIVE_DSH_BIN || '';
export const SUITE_ROOT = process.env.LIVE_SUITE_ROOT || '';
export const SUITE_RUNNER = SUITE_ROOT ? join(SUITE_ROOT, 'runner.py') : '';
export const SUITE_MANIFEST = SUITE_ROOT ? join(SUITE_ROOT, 'manifest.json') : '';
export const SUITE_CWD = SUITE_ROOT ? resolve(SUITE_ROOT, '..', '..') : '';
export const REQUIRED_LIVE_ENV = Object.freeze({ LIVE_DSH_BIN: DSH_BIN, LIVE_SUITE_ROOT: SUITE_ROOT });
export function requireLive(keys = Object.keys(REQUIRED_LIVE_ENV)) {
  const missing = keys.filter((k) => !REQUIRED_LIVE_ENV[k]);
  if (missing.length) throw Object.assign(new Error('live trial is not configured: set ' + missing.join(', ') + ' (the live trial needs a private task suite and a dsh CLI; the demo, tests and offline benchmark need neither)'), { code: 'LIVE_CONFIG' });
}
// The plugin under test: name and tarball come from the repo's own package.json (renamed by the
// owner to dsh-workbench-context); the bundle row id in --dump-config equals the package name.
export const PKG = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
export const WORKBENCH_BUNDLE = PKG.name;
export const WORKBENCH_TGZ = join(REPO, 'dist', `${PKG.name}-${PKG.version}.tgz`);
export const WORKBENCH_TOOL = 'workbench_context'; // lib/tool.mjs TOOL_NAME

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

export const STATUSES = ['passed', 'failed', 'session_error', 'provider_quota', 'timeout', 'skipped', 'route_mismatch'];
export const EXIT = { OK: 0, ERROR: 1, BUDGET_EXHAUSTED: 3, ROUTE_MISMATCH: 4 };

// The default model a headless run uses comes from the owner's settings.yaml (agent-default-model), read live
// by the agent-default-model service; a --patch row cannot override it. Only the provider and model ids are read.
export function currentDefaultRoute(home = DSH_HOME) {
  let text;
  try { text = readFileSync(join(home, 'settings.yaml'), 'utf8'); } catch { return null; }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^agent-default-model:\s*$/.test(l));
  if (start < 0) return null;
  const out = {};
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^\S/.test(l)) break;
    const m = /^\s+(provider|model):\s*([^#\s]+)\s*$/.exec(l);
    if (m) out[m[1]] = m[2];
  }
  return out.provider && out.model ? out : null;
}
export const routeId = (r) => (r ? `${r.provider}/${r.model}` : null);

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
  if (maxRuns !== Infinity && (!Number.isInteger(maxRuns) || maxRuns < 1)) throw new Error('--max-runs must be a positive integer');
  return { tasks, rounds, maxRuns };
}
