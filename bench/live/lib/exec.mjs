// Process helpers. The dsh run is always an async spawn with a timer kill — never spawnSync —
// so the event loop stays free (countdown lines) and the whole process tree dies on timeout.
import { spawn, spawnSync } from 'node:child_process';
import { DSH_HOME, SETUP_TIMEOUT_MS } from './config.mjs';

// Inherit the process env (PATH and the owner's route stay in place; nothing is copied), drop
// GIT_CONFIG_* (injected Git configuration would leak into task 13's fixture commit), then add ours.
export function childEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of Object.keys(env)) if (k.toUpperCase().startsWith('GIT_CONFIG_')) delete env[k];
  return env;
}
export const dshEnv = () => childEnv({ DSH_HOME, DSH_TELEMETRY_DISABLED: '1' });

export function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
}

export function runProcess(cmd, args, { cwd, env = process.env, timeoutMs = 600_000, shell = false, cap = 4_000_000 } = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let out = '', err = '', timedOut = false, settled = false, spawnError = null, child, timer;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ cmd, args, code, signal, timedOut, spawnError, stdout: out, stderr: err, ms: Date.now() - startedAt, pid: child?.pid ?? null });
    };
    try { child = spawn(cmd, args, { cwd, env, shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { spawnError = e.message; return finish(null, null); }
    timer = setTimeout(() => { timedOut = true; killTree(child.pid); setTimeout(() => finish(null, null), 5_000).unref(); }, timeoutMs);
    child.stdout.on('data', (b) => { if (out.length < cap) out += b.toString('utf8'); });
    child.stderr.on('data', (b) => { if (err.length < cap) err += b.toString('utf8'); });
    child.on('error', (e) => { spawnError = e.message; if (!child.pid) finish(null, null); });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// pnpm and npm are .cmd shims on Windows: they need a shell. One quoted command line is passed
// (never an args array with shell:true, which Node 24 deprecates); the pieces here never contain
// spaces or shell metacharacters (profile dir, "remove <bundle>", "add --ignore-scripts <tgz>").
export const shellLine = (cmd, args) => [cmd, ...args].map((a) => (/^[A-Za-z0-9_@./:+-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`)).join(' ');
export const pnpm = (args, cwd) => runProcess(shellLine('pnpm', args), [], { cwd, env: childEnv(), timeoutMs: SETUP_TIMEOUT_MS, shell: true });

let pyCache = null;
export async function detectPython(log = () => {}) {
  if (pyCache) return pyCache;
  for (const [cmd, prefix] of [['python', []], ['py', ['-3']]]) {
    const r = await runProcess(cmd, [...prefix, '-I', '-B', '-c', 'import sys;print(sys.executable)'], { timeoutMs: 30_000 });
    if (r.code === 0 && r.stdout.trim()) { pyCache = { cmd, prefix, executable: r.stdout.trim().split(/\r?\n/).at(-1) }; break; }
  }
  if (!pyCache) throw new Error('no python found: tried "python" then "py -3"');
  log(`python: ${pyCache.executable} (via "${[pyCache.cmd, ...pyCache.prefix].join(' ')}")`);
  return pyCache;
}
