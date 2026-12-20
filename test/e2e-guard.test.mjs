import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeProblems } from '../scripts/lib/e2e-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'e2e-mock.mjs');
const scratch = () => mkdtempSync(join(tmpdir(), 'wb-guard-'));

test('guard: a real home, a signed-in home and a missing path are refused', () => {
  assert.deepEqual(homeProblems(homedir()).includes('is the operating-system home directory'), true);
  assert.ok(homeProblems(join(homedir(), '.dsh')).length > 0, 'the default DSH home is refused');
  assert.deepEqual(homeProblems(join(homedir(), 'definitely-not-a-home-' + process.pid)), ['does not exist']);
  const signedIn = scratch();
  try {
    writeFileSync(join(signedIn, '.credentials.yaml'), 'token: not-a-real-secret\n');
    assert.ok(homeProblems(signedIn).some((p) => p.includes('.credentials.yaml')), 'a home with credentials is refused');
  } finally { rmSync(signedIn, { recursive: true, force: true }); }
  const desktop = scratch();
  try {
    mkdirSync(join(desktop, 'profiles', 'web'), { recursive: true });
    writeFileSync(join(desktop, 'profiles', 'web', 'package.json'), '{}');
    assert.ok(homeProblems(desktop).some((p) => p.includes('desktop/web profile')), 'a real installation profile is refused');
  } finally { rmSync(desktop, { recursive: true, force: true }); }
});

test('guard: an isolated home passes', () => {
  const iso = scratch();
  try {
    mkdirSync(join(iso, 'profiles', 'headless'), { recursive: true });
    writeFileSync(join(iso, 'profiles', 'headless', 'package.json'), '{}');
    assert.deepEqual(homeProblems(iso), [], 'an isolated home with a headless profile is allowed');
  } finally { rmSync(iso, { recursive: true, force: true }); }
});

test('e2e-mock: missing arguments print usage and change nothing', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.ok(r.stderr.includes('usage: node scripts/e2e-mock.mjs <DSH_HOME>'), r.stderr);
});

test('e2e-mock: a signed-in home is refused before any session state is touched', () => {
  const home = scratch();
  try {
    writeFileSync(join(home, '.credentials.yaml'), 'token: not-a-real-secret\n');
    mkdirSync(join(home, 'sessions', 'p1'), { recursive: true });
    const sentinel = join(home, 'sessions', 'p1', 'session.jsonl');
    writeFileSync(sentinel, '{"type":"sentinel"}\n');
    const r = spawnSync(process.execPath, [SCRIPT, home], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 2, r.stderr);
    assert.ok(r.stderr.includes('refusing to run against'), r.stderr);
    assert.ok(r.stderr.includes('.credentials.yaml'), r.stderr);
    assert.ok(existsSync(sentinel), 'the refusal must happen before anything in the home is deleted or moved');
    assert.ok(existsSync(join(home, 'sessions')), 'the sessions directory is still in place');
    assert.equal(existsSync(join(home, 'e2e-workspace')), false, 'no workspace was created');
    assert.equal(existsSync(join(home, 'e2e-overlay.patch.yml')), false, 'no overlay was written');
    assert.equal(existsSync(join(home, 'e2e-evidence')), false, 'no evidence directory was created');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('e2e-mock: the script no longer deletes a sessions directory', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(SCRIPT, 'utf8');
  assert.ok(!/rmSync\(join\(dshHome, 'sessions'\)/.test(src), 'sessions must be moved aside, never removed');
  assert.ok(/renameSync\(sessionsDir, sessionsMovedTo\)/.test(src), 'sessions are moved to sessions.bak-<stamp>');
  assert.ok(/homeProblems\(dshHome\)/.test(src), 'the guard runs before the first destructive step');
  const guardAt = src.indexOf('homeProblems(dshHome)');
  const renameAt = src.indexOf('renameSync(sessionsDir');
  assert.ok(guardAt > 0 && renameAt > guardAt, 'the guard must precede the session move');
});
