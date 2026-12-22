import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXAMPLE_ROOT, MANUAL_TEST_COMMAND, PY_EXAMPLE_ROOT, makeExampleFs, renderCompare, renderDemo, runDemo, verifyDemo, verifyCompare } from '../scripts/demo.mjs';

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
  assert.ok(run.stdout.includes('node scripts/demo.mjs [--json] [--compare] [--example checkout|subscriptions] [--root <dir>]'), run.stdout);
  assert.ok(run.stdout.includes('--root runs against a copy of the example'), run.stdout);
});

test('demo: the example test command it prints really passes', () => {
  const out = execFileSync(process.execPath, ['--test', 'examples/checkout/test/checkout.test.js'], { cwd: REPO, encoding: 'utf8', env: childEnv() });
  assert.ok(/pass 3/.test(out), out);
});

test('demo: --compare reroutes one import, keeps the call site, and flips the behavior check', async () => {
  const before = await readFile(join(EXAMPLE_ROOT, 'shop', 'index.js'), 'utf8');
  const run = runCli(['--compare', '--json'], REPO);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const j = JSON.parse(run.stdout);
  assert.equal(j.ok, true, JSON.stringify(j.failures));
  assert.equal(j.result.before.definition.path, 'shop/policy.js');
  assert.equal(j.result.after.definition.path, 'archive/policy.js');
  const callRow = renderCompare(j.result).split('\n').find(line => line.startsWith('call site'));
  assert.equal(callRow.split('app/checkout.js:4').length - 1, 2, callRow);
  const caller = (r) => r.evidence.find((e) => e.kind === 'caller');
  assert.equal(caller(j.result.before).alias, 'permitted');
  assert.equal(caller(j.result.after).alias, 'permitted');
  assert.match(caller(j.result.before).reason, /uses it at line 4$/);
  assert.match(caller(j.result.after).reason, /uses it at line 4$/);
  assert.deepEqual(j.result.after.tests, [], 'the unit test still imports the old rule directly, so it is no longer a test of the reached definition');
  assert.deepEqual(j.result.after.shadowed.map((s) => s.path), ['shop/policy.js']);
  assert.equal(j.result.behavior.before.exit, 0);
  assert.notEqual(j.result.behavior.after.exit, 0);
  assert.ok(j.result.behavior.after.failing.includes('blocks a cart that has not been paid for'), JSON.stringify(j.result.behavior.after));
  assert.equal(await readFile(join(EXAMPLE_ROOT, 'shop', 'index.js'), 'utf8'), before, '--compare must not edit the repository');
});

test('demo: --compare exits nonzero when the rerouted definition does not move', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-compare-broken-'));
  try {
    await cp(EXAMPLE_ROOT, dir, { recursive: true });
    await rename(join(dir, 'archive', 'policy.js'), join(dir, 'archive', 'policy.moved.js'));
    const run = runCli(['--compare', '--root', dir], REPO);
    assert.equal(run.status, 1, 'expected exit 1, got ' + run.status + '\n' + run.stdout + run.stderr);
    assert.ok(run.stdout.includes('COMPARE FAILED'), run.stdout);
    assert.ok(run.stdout.includes('after: definition must move to archive/policy.js'), run.stdout);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('demo: verifyCompare rejects a claimed flip that did not happen', async () => {
  const run = runCli(['--compare', '--json'], REPO);
  const j = JSON.parse(run.stdout);
  const same = { ...j.result, after: j.result.before, behavior: { before: j.result.behavior.before, after: j.result.behavior.before } };
  const failures = verifyCompare(same, { beforeDef: 'shop/policy.js', afterDef: 'archive/policy.js', caller: 'app/checkout.js', callLine: 4, beforeTests: 1, afterTests: 0, limits: j.result.limits, behaviorFailing: 'blocks a cart that has not been paid for' });
  assert.ok(failures.some((m) => m.includes('after: definition must move')), failures.join('\n'));
  assert.ok(failures.some((m) => m.includes('the rerouted copy must FAIL')), failures.join('\n'));
});

test('demo: the Python example answers the same question through a package re-export', async () => {
  const run = runCli(['--example', 'subscriptions', '--json'], REPO);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const j = JSON.parse(run.stdout);
  assert.equal(j.ok, true, JSON.stringify(j.failures));
  assert.equal(j.result.definition.path, 'subscriptions/policy.py');
  assert.equal(j.result.definition.kind, 'python-def');
  const caller = j.result.evidence.find((e) => e.kind === 'caller');
  assert.equal(caller.path, 'app/access.py');
  assert.equal(caller.alias, 'permitted');
  assert.match(caller.reason, /uses it at line 5$/);
  assert.ok(j.result.evidence.some((e) => e.kind === 'importer' && e.path === 'subscriptions/__init__.py'));
  assert.deepEqual(j.result.shadowed.map((s) => s.path).sort(), ['archive/policy.py', 'subscriptions/legacy.py']);
  assert.ok(j.result.evidence.every((e) => !e.path.startsWith('archive/')));
});

test('demo: the Python example --compare reroutes the package import and flips behavior when an interpreter exists', async () => {
  const run = runCli(['--example', 'subscriptions', '--compare', '--json'], REPO);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const j = JSON.parse(run.stdout);
  assert.equal(j.ok, true, JSON.stringify(j.failures));
  assert.equal(j.result.after.definition.path, 'subscriptions/legacy.py');
  const callRow = renderCompare(j.result).split('\n').find(line => line.startsWith('call site'));
  assert.equal(callRow.split('app/access.py:5').length - 1, 2, callRow);
  assert.deepEqual(j.result.after.shadowed.map((s) => s.path).sort(), ['archive/policy.py', 'subscriptions/policy.py']);
  if (!j.result.behavior.before.skipped) {
    assert.equal(j.result.behavior.before.exit, 0);
    assert.notEqual(j.result.behavior.after.exit, 0);
    assert.ok(j.result.behavior.after.failing.includes('test_denies_a_subscription_that_has_not_been_paid_for'), JSON.stringify(j.result.behavior.after));
  }
});

test('demo: an unknown example name fails loudly instead of falling back', () => {
  const run = runCli(['--example', 'nope'], REPO);
  assert.equal(run.status, 2);
  assert.ok(run.stderr.includes('unknown example: nope'), run.stderr);
  assert.ok(run.stderr.includes('choose checkout or subscriptions'), run.stderr);
});

test('demo: the Python example is a real workspace and its own test passes where python exists', async () => {
  assert.ok(PY_EXAMPLE_ROOT.endsWith('subscriptions'));
  const run = runCli(['--example', 'subscriptions', '--compare', '--json'], REPO);
  const j = JSON.parse(run.stdout);
  if (j.result.behavior.before.skipped) return; // no interpreter on this machine: the run said so
  assert.match(j.result.behavior.before.output, /ok: access\(\) behavior as expected/);
});
