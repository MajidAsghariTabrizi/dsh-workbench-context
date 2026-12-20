// bench30 suite access through its own runner.py (never the graders directly):
//   python -B runner.py materialize <id> <trial>  -> {worktree, prompt, allowedOperations}   (trial dirs are never overwritten)
//   python -B runner.py grade <id> <trial>        -> {status: PASS|FAIL| ERROR, reason?}      exit 0 / 1 / 2
// grade() already copies the submission to a temp workspace, strips the environment and runs the
// grader as python -I -B — the README requires going through it for exactly that reason.
import { GRADE_TIMEOUT_MS, MATERIALIZE_TIMEOUT_MS, SUITE_CWD, SUITE_RUNNER, TRIAL_RE } from './config.mjs';
import { childEnv, runProcess } from './exec.mjs';

async function suite(py, args, timeoutMs) {
  const r = await runProcess(py.cmd, [...py.prefix, '-B', SUITE_RUNNER, ...args], { cwd: SUITE_CWD, env: childEnv({ PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' }), timeoutMs });
  let json = null;
  try { json = JSON.parse(r.stdout.trim()); } catch { /* surfaced by the caller */ }
  return { ...r, json };
}

export async function materialize(py, task, trial) {
  const r = await suite(py, ['materialize', task, trial], MATERIALIZE_TIMEOUT_MS);
  if (r.code !== 0 || !r.json?.worktree) throw new Error(`materialize ${task} ${trial} failed (exit ${r.code}): ${(r.stderr || r.stdout).trim().slice(-600)}`);
  return r.json;
}

// Trial dirs are never overwritten (runner.py copytree), so a re-run under the same run-id probes
// for a free name: base, base-2, base-3 … Length stays within runner.py's 48-character limit.
export async function materializeFresh(py, task, base) {
  for (let n = 1; n <= 9; n++) {
    const trial = n === 1 ? base : `${base}-${n}`;
    if (!TRIAL_RE.test(trial)) throw new Error(`trial name too long: ${trial} — use a shorter --run-id`);
    try { return { trial, mat: await materialize(py, task, trial) }; }
    catch (e) { if (n === 9 || !/already exists|WinError 183/.test(e.message)) throw e; }
  }
}

// Record the verdict exactly as the grader reports it. ERROR = ungraded (README), never a negative control.
export async function grade(py, task, trial) {
  const r = await suite(py, ['grade', task, trial], GRADE_TIMEOUT_MS);
  return { exitCode: r.code, status: r.json?.status ?? null, reason: r.json?.reason ?? null, timedOut: r.timedOut, ms: r.ms, stdout: r.stdout.trim().slice(0, 600), stderrTail: r.stderr.trim().slice(-600) };
}

// The prompt is identical for both arms. Wrapping follows the legacy runner's convention.
export function buildPrompt(mat) {
  return [
    'You are solving a self-contained engineering benchmark task in this isolated directory: ' + mat.worktree,
    'Work only inside this directory. Never read or write the benchmark runner, graders, gold answers, other trials, or parent repository. Do not inspect files outside the worktree.',
    'Do not commit, push, fetch, install packages, or use the network. Do not delegate. Use only the allowed operations below.',
    'Task: ' + mat.prompt,
    'Allowed operations: ' + (mat.allowedOperations || []).join(' | '),
    'When finished, make sure every required output file is written, run the available local check if one exists, and give a concise summary of changes and checks.',
  ].join('\n');
}

// Per-run overlay: a YAML top-level array that literally starts with "- id:". No model/provider
// rows — the owner's default route is used unchanged. Paths are forward-slashed for YAML.
export function overlayYaml(sessionRoot) {
  return [
    '- id: session-title-llm',
    '  disabled: true',
    '- id: session-persistence-jsonl',
    '  config:',
    `    root: '${sessionRoot.replace(/\\/g, '/')}'`,
    '    compression: none',
    '    packChunks: false',
    '',
  ].join('\n');
}
