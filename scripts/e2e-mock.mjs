// Spend-free end-to-end: the real dsh CLI boots the isolated profile (with dsh-workbench-context
// installed from the tarball), a scripted mock LLM server asks for workbench_context, the real
// agent loop + ToolRuntime execute it against a real on-disk workspace through ctx.fs.
// Usage: node scripts/e2e-mock.mjs <DSH_HOME> [--out <evidence-dir>]
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { genTs } from '../bench/gen.mjs';
import { homeProblems, timestamp } from './lib/e2e-guard.mjs';

const dshHome = process.argv[2];
// Validate the arguments before any path is built from them: a missing DSH_HOME must print usage, not crash.
if (!dshHome || !existsSync(dshHome)) { console.error('usage: node scripts/e2e-mock.mjs <DSH_HOME> [--out dir] [--dsh-root <node_modules dir>]'); process.exit(2); }
// Refuse a real home BEFORE anything is created or moved inside it: this helper clears session state.
{
  const problems = homeProblems(dshHome);
  if (problems.length) {
    console.error('refusing to run against ' + dshHome + ': ' + problems.join('; ') + '\n' +
      'This script moves session state aside and creates files inside the DSH_HOME you pass. Pass a disposable isolated home (the one your pack/add rehearsal created), never your real ~/.dsh. Nothing was changed.');
    process.exit(2);
  }
}
const outDir = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : join(dshHome, 'e2e-evidence');
const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
// --dsh-root <dir>: the node_modules directory holding @deepseek-ai/{dsh,dsh-llm-mock-server} of the
// host version under test. Resolution order: --dsh-root, $DSH_GLOBAL_ROOT, `npm root -g`.
// Node 24 refuses to spawn a .cmd file without a shell (EINVAL), so on Windows the whole command goes through
// the shell as one string; passing an argument array with shell:true is deprecated and unnecessary here.
const npmGlobalRoot = () => {
  const opts = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
  try {
    return process.platform === 'win32'
      ? execFileSync('npm root -g', { ...opts, shell: true }).trim()
      : execFileSync('npm', ['root', '-g'], opts).trim();
  } catch { return ''; }
};
const globalRoot = process.argv.includes('--dsh-root') ? process.argv[process.argv.indexOf('--dsh-root') + 1]
  : process.env.DSH_GLOBAL_ROOT ? process.env.DSH_GLOBAL_ROOT
  : npmGlobalRoot();
const dshAnchor = join(globalRoot, '@deepseek-ai', 'dsh', 'package.json');
if (!globalRoot || !existsSync(dshAnchor)) {
  console.error('cannot locate an installed @deepseek-ai/dsh package. Pass --dsh-root <dir> (the node_modules directory that holds @deepseek-ai/dsh), or set DSH_GLOBAL_ROOT, or install the host globally first: npm i -g @deepseek-ai/dsh');
  process.exit(2);
}
const req = createRequire(dshAnchor);
const { startMockLlmServer } = await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-llm-mock-server')).href);
const dshBin = join(dirname(dshAnchor), 'lib', 'bin.js');

// Earlier runs leave session artifacts behind and a backend configured for zstd refuses to open a
// root that still holds plain .jsonl files. Move the directory aside instead of deleting it: the
// isolated home may hold evidence, and nothing this script does should be irreversible.
const sessionsDir = join(dshHome, 'sessions');
let sessionsMovedTo = null;
if (existsSync(sessionsDir)) { sessionsMovedTo = join(dshHome, 'sessions.bak-' + timestamp()); renameSync(sessionsDir, sessionsMovedTo); }
const wsDir = join(dshHome, 'e2e-workspace');
rmSync(wsDir, { recursive: true, force: true });
const ws = genTs(101, 1);
const target = ws.oracle[0];
const writeTree = (tree, base) => { for (const [p, c] of Object.entries(tree)) { const abs = join(base, p); mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, c); } };
writeTree(ws.tree, wsDir);

const events = [];
const mock = await startMockLlmServer({ port: 0, sequence: ['tool_call_success', 'success'], repeatLast: true, successText: 'done', toolName: 'workbench_context', toolArguments: JSON.stringify({ anchor: target.anchor, symbol: target.symbol }), onEvent: (e) => events.push(e) });
const overlay = join(dshHome, 'e2e-overlay.patch.yml');
const yaml = [
  '- id: agent-default-model',
  '  config:',
  '    provider: deepseek-official',
  '    model: mock-model',
  '- id: llm-deepseek',
  '  config:',
  "    baseURL: '" + mock.baseURL + "'",
  '    apiKeyEnv: DEEPSEEK_API_KEY',
  '    models:',
  '      - id: mock-model',
  '- id: session-title-llm',
  '  disabled: true',
];
// The plugin is mounted only through the profile's registered bundle (the documented install path):
// a patch row naming a path or a .tgz composes into --dump-config but the loader cannot resolve it.
const overlayText = yaml;
writeFileSync(overlay, overlayText.join('\n') + '\n');
mkdirSync(outDir, { recursive: true });

// Async spawn: the mock server lives in THIS process and can only serve while the event loop runs.
function runDsh(task) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [dshBin, '--profile', 'headless', '--patch', overlay, task], { cwd: wsDir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'mock-key' } });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const killer = setTimeout(() => child.kill(), 170_000);
    child.on('exit', (status, signal) => { clearTimeout(killer); resolve({ status: signal ? null : status, stdout, stderr, cmd: 'dsh --profile headless --patch e2e-overlay.patch.yml "' + task + '"' }); });
  });
}
const task = 'Call workbench_context with anchor "' + target.anchor + '" and symbol "' + target.symbol + '", then answer with the word done.';
const t0 = Date.now();
const run = await runDsh(task);
const wallMs = Date.now() - t0;
// Session log: DSH_HOME/sessions/**/session.jsonl (newest).
const sessionsRoot = join(dshHome, 'sessions');
let sessionFile = null, newest = 0;
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/^session(\.v\d+)?\.jsonl(\.zstd)?$/.test(e.name)) { const m = statMtime(p); if (m > newest) { newest = m; sessionFile = p; } } } };
function statMtime(p) { return statSync(p).mtimeMs; }
if (existsSync(sessionsRoot)) walk(sessionsRoot);
const rawLog = sessionFile ? (sessionFile.endsWith('.zstd') ? zstdDecompressSync(readFileSync(sessionFile)).toString('utf8') : readFileSync(sessionFile, 'utf8')) : '';
const lines = rawLog.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const toolCalls = lines.filter((l) => l.type === 'tool/call' && l.data?.name === 'workbench_context').map((l) => ({ callId: l.data.callId, arguments: l.data.arguments }));
const toolResults = lines.filter((l) => l.type === 'tool/result' && toolCalls.some((c) => c.callId === l.data?.message?.source?.callId)).map((l) => { const parts = (l.data.message.content ?? []).flatMap((c) => c.content ?? [c]); return { callId: l.data.message.source.callId, isError: parts.some((p) => p.isError === true), text: parts.map((c) => c.text ?? '').join('') }; });
const resultText = toolResults[0]?.text ?? '';
const checks = {
  cliExitZero: run.status === 0,
  finalTextIsDone: run.stdout.trim().split(/\r?\n/).pop() === 'done',
  mockServedTwoRequests: (mock.requests?.length ?? 0) >= 2,
  toolCalledOnce: toolCalls.length === 1,
  toolArgumentsMatch: JSON.stringify(toolCalls[0]?.arguments ?? {}).includes(target.symbol) && JSON.stringify(toolCalls[0]?.arguments ?? {}).includes(target.anchor),
  toolResultNotError: toolResults[0]?.isError === false,
  definitionCorrect: resultText.includes('Definition: ' + target.owner + ':' + target.ownerLine),
  callersListed: target.callers.every((c) => resultText.includes(c)),
  planPresent: resultText.includes('Plan:') && resultText.includes('[planned]') && resultText.includes('verify is a plan until an authorized runner executes the checks'),
  noSecretLeak: !resultText.includes('not-a-real-secret') && !resultText.includes('PRIVATE KEY'),
  sessionLogFound: !!sessionFile,
};
const pass = Object.values(checks).every(Boolean);
const evidence = { generatedAt: new Date().toISOString(), dshHome, sessionsMovedTo, workspace: wsDir, target: { symbol: target.symbol, anchor: target.anchor, owner: target.owner, ownerLine: target.ownerLine, callers: target.callers }, mockRequests: mock.requests?.length ?? null, mockEvents: events.map((e) => ({ attempt: e.attempt, kind: e.kind ?? e.type, behavior: e.behavior })), cli: { cmd: run.cmd, exit: run.status, wallMs, stdoutTail: run.stdout.slice(-300), stderrTail: run.stderr.slice(-600) }, sessionFile, toolCalls, toolResult: resultText, checks, pass };
writeFileSync(join(outDir, 'e2e-mock.json'), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ pass, checks, wallMs, exit: run.status, sessionFile, events: evidence.mockEvents }));
if (!pass) { console.log('--- stdout tail ---' + run.stdout.slice(-800) + '\n--- stderr tail ---' + run.stderr.slice(-1500) + '\n--- result head ---' + resultText.slice(0, 1200)); process.exitCode = 1; }
await mock.close?.();