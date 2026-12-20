import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));

test('package: the tarball ships only allowlisted runtime and documentation files, with no lifecycle scripts', () => {
  const r = spawnSync('npm pack --dry-run --json --ignore-scripts', { cwd: repo, encoding: 'utf8', shell: true });
  assert.equal(r.status, 0, r.stderr);
  const [info] = JSON.parse(r.stdout);
  const files = info.files.map((f) => f.path);
  for (const f of ['package.json', 'lib/index.mjs', 'lib/tool.mjs', 'lib/selector.mjs', 'lib/indexer.mjs', 'lib/languages.mjs', 'lib/host-fs.mjs', 'lib/lsp.mjs', 'lib/render.mjs', 'cordis.patch.yml', 'LICENSE', 'README.md', 'CHANGELOG.md', 'SECURITY.md']) assert.ok(files.includes(f), 'ships ' + f);
  for (const f of files) assert.ok(!/^(test|bench|scripts|examples|node_modules|dist|docs\/bench)\//.test(f) && !/^(\.npmrc|pnpm-lock\.yaml|\.gitignore)$/.test(f), 'must not ship ' + f);
  for (const k of ['preinstall', 'install', 'postinstall', 'prepare', 'prepack', 'postpack', 'prepublish', 'prepublishOnly']) assert.equal(pkg.scripts?.[k], undefined, 'no lifecycle script ' + k);
  assert.equal(info.entryCount, files.length);
});

test('package: module metadata matches what the host contract needs', () => {
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, 'lib/index.mjs');
  assert.equal(pkg.files.includes('lib'), true);
  for (const p of ['@deepseek-ai/dsh-tools', '@deepseek-ai/cordis', '@deepseek-ai/schemastery']) assert.ok(pkg.peerDependencies[p], 'peer ' + p);
  assert.equal(typeof pkg.engines.node, 'string');
  // Only versions exercised by scripts/smoke-isolated.ps1 and scripts/e2e-mock.mjs belong in this list.
  assert.equal(pkg.engines.dsh, '0.1.0-rc.7 || 0.3.0-rc.4');
  assert.ok(pkg.dsh?.bundle?.patch, 'dsh.bundle.patch declared');
});

test('package: the bundle patch inserts the plugin once with the documented defaults', () => {
  const y = readFileSync(join(repo, 'cordis.patch.yml'), 'utf8');
  assert.equal((y.match(/- id: dsh-workbench-context/g) || []).length, 1);
  assert.match(y, /- insert:\s*\n\s*- id: dsh-workbench-context\s*\n\s*name: dsh-workbench-context\s*\n\s*inject:\s*\n\s*- tools\s*\n\s*- fs/);
  for (const k of ['enabled', 'useLsp', 'maxFiles', 'maxBytes', 'maxElapsedMs', 'timeoutMs']) assert.ok(y.includes(k + ':'), 'config key ' + k);
});

test('package: every file the entry imports exists in the tarball list', () => {
  const entry = readFileSync(join(repo, 'lib/index.mjs'), 'utf8');
  const local = [...entry.matchAll(/from '(\.\/[^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(local, ['./tool.mjs']);
  for (const l of local) assert.ok(readFileSync(join(repo, 'lib', l)), l);
});
