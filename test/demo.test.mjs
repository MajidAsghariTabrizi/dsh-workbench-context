import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXAMPLE_ROOT, MANUAL_TEST_COMMAND, makeExampleFs, renderDemo, runDemo, verifyDemo } from '../scripts/demo.mjs';

const REPO = resolve(fileURLToPath(import.meta.url), '..', '..');
const DEMO = join(REPO, 'scripts', 'demo.mjs');
const stable = (result) => JSON.stringify({ ...result, stats: { ...result.stats, elapsedMs: 0 } });
// A nested `node --test` inherits NODE_TEST_CONTEXT and suppresses its own reporter, so
// every child this file spawns gets a scrubbed environment.
const childEnv = () => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return env; };
const runCli = (args, cwd) => spawnSync(process.execPath, [DEMO, ...args], { cwd, encoding: 'utf8', env: childEnv() });

test('demo: the expected answer passes its own independent assertions', async () => {
  const result = await runDemo();
  assert.deepEqual(verifyDemo(result), []);
  assert.equal(result.definition.path, 'shop/policy.js');
  assert.equal(result.evidence.find((e) => e.kind === 'caller').alias, 'permitted');
  assert.ok(result.evidence.find((e) => e.kind === 'caller').via.includes('shop/index.js'), 'the re-export path is reported');
  assert.ok(result.tests.includes('shop/policy.test.js'));
  assert.deepEqual(result.shadowed.map((s) => s.path), ['archive/policy.js']);
  assert.equal(result.counts.mentions, 0);
  assert.ok(result.evidence.every((e) => !e.path.startsWith('..') && !/\.\.[\\/]/.test(e.path)));
});

test('demo: same answers from any working directory and from a path with spaces', async () => {
  const base = await runDemo();
  const a = runCli(['--json'], REPO);
  const b = runCli(['--json'], tmpdir());
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  const ja = JSON.parse(a.stdout); const jb = JSON.parse(b.stdout);
  assert.equal(ja.ok, true);
  assert.equal(stable(ja.result), stable(base));
  assert.equal(stable(jb.result), stable(base));
  const spaced = join(await mkdtemp(join(tmpdir(), 'wb demo ')), 'checkout copy');
  try {
    await cp(EXAMPLE_ROOT, spaced, { recursive: true });
    const c = runCli(['--json', '--root', spaced], tmpdir());
    assert.equal(c.status, 0, c.stderr);
    const jc = JSON.parse(c.stdout);
    assert.equal(stable(jc.result), stable(base), 'a copy of the example under a path with spaces answers identically');
  } finally { await rm(join(spaced, '..'), { recursive: true, force: true }); }
});

test('demo: the human-readable output is a stable transcript without wall-clock timings', async () => {
  const text = renderDemo(await runDemo());
  assert.ok(text.includes('shop/policy.js:1-3'), text);
  assert.ok(text.includes('as permitted from shop/index.js'), text);
  assert.ok(text.includes('archive/policy.js:1'), text);
  assert.ok(text.includes(MANUAL_TEST_COMMAND), text);
  assert.ok(text.includes('usage  4 files'), text);
  assert.ok(/partial false/.test(text), text);
  assert.ok(!/\d+ ?ms\b/.test(text), 'no wall-clock timing in the stable output: ' + text);
});

test('demo: a failed assertion exits nonzero (the decoy rule is removed from a copy)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-broken-'));
  try {
    await cp(EXAMPLE_ROOT, dir, { recursive: true });
    await rename(join(dir, 'shop', 'policy.js'), join(dir, 'shop', 'policy.moved.js'));
    const run = runCli(['--root', dir], REPO);
    assert.equal(run.status, 1, 'expected exit 1, got ' + run.status + '\n' + run.stdout + run.stderr);
    assert.ok(run.stdout.includes('SELF-CHECK FAILED'), run.stdout);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('demo: the assertions reject a tampered result (decoy leaked, comment counted, caps broken)', async () => {
  const good = await runDemo();
  const leaky = { ...good, evidence: [...good.evidence, { kind: 'definition', path: 'archive/policy.js', score: 1000, reason: 'tampered', ranges: [{ startLine: 1, endLine: 1, text: 'x' }], bytes: 1 }] };
  assert.ok(verifyDemo(leaky).some((m) => m.includes('decoy archive/policy.js must never be returned')));
  const comment = { ...good, evidence: [...good.evidence, { kind: 'caller', path: 'notes/history.js', score: 700, reason: 'tampered', ranges: [{ startLine: 1, endLine: 1, text: 'x' }], bytes: 1 }] };
  assert.ok(verifyDemo(comment).some((m) => m.includes('a comment must not count as a caller')));
  assert.ok(verifyDemo({ ...good, usage: { ...good.usage, files: 9 } }).some((m) => m.includes('file cap exceeded')));
  assert.ok(verifyDemo({ ...good, usage: { ...good.usage, bytes: 99999 } }).some((m) => m.includes('byte cap exceeded')));
  assert.ok(verifyDemo({ ...good, definition: { ...good.definition, path: '../outside.js' } }).some((m) => m.includes('inside the example root')));
  assert.ok(verifyDemo({ ...good, ok: false, error: { code: 'TAMPERED', message: 'x' } }).length > 0);
});

test('demo: the standalone adapter refuses to resolve anything outside its root', async () => {
  const fs = makeExampleFs();
  await assert.rejects(() => fs.readFileBytes('../package.json'), (err) => err.code === 'DEMO_PATH_ESCAPE');
  await assert.rejects(() => fs.listDir('../../lib'), (err) => err.code === 'DEMO_PATH_ESCAPE');
  const abs = resolve(EXAMPLE_ROOT, '..', '..', 'package.json');
  await assert.rejects(() => fs.readFileBytes(abs), (err) => err.code === 'DEMO_PATH_ESCAPE');
  assert.ok(Buffer.from(await fs.readFileBytes('shop/policy.js')).toString('utf8').includes('export function canOrder'));
});

test('demo: unknown arguments fail loudly instead of guessing', () => {
  const run = runCli(['--wat'], REPO);
  assert.equal(run.status, 2);
  assert.ok(run.stderr.includes('unknown argument: --wat'), run.stderr);
});

test('demo: --help prints usage and exits 0', () => {
  const run = runCli(['--help'], REPO);
  assert.equal(run.status, 0);
  assert.ok(run.stdout.includes('node scripts/demo.mjs [--json] [--root <dir>]'), run.stdout);
});

test('demo: the example test command it prints really passes', () => {
  const out = execFileSync(process.execPath, ['--test', 'examples/checkout/test/checkout.test.js'], { cwd: REPO, encoding: 'utf8', env: childEnv() });
  assert.ok(/pass 3/.test(out), out);
});