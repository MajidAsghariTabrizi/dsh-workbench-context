import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderBenchTable } from '../scripts/bench-table.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readme = () => readFileSync(join(ROOT, 'README.md'), 'utf8');

// Documented normalization: line endings (CRLF/CR -> LF) and a trailing newline. Nothing else.
const norm = (s) => s.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
const fence = (block) => block.split('\n').slice(1, -1).join('\n'); // strip the ```text opener and closer

function block(name) {
  const md = readme();
  const start = '<!-- check:' + name + ':start -->';
  const end = '<!-- check:' + name + ':end -->';
  const a = md.indexOf(start);
  const b = md.indexOf(end);
  assert.ok(a >= 0 && b > a, 'README.md must carry the markers ' + start + ' ... ' + end);
  return norm(fence(md.slice(a + start.length, b).trim()));
}

const demo = (...args) => {
  const r = spawnSync(process.execPath, ['scripts/demo.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, 'demo exited ' + r.status + ': ' + (r.stdout || '') + (r.stderr || ''));
  return norm(r.stdout);
};

// The expected text search transcript, computed from the example tree the same way git grep prints it:
// paths relative to the repository root, sorted, then line order, path:line:text.
const grep = (symbol, dir) => {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const files = walk(join(ROOT, dir)).map((p) => p.slice(ROOT.length + 1).replaceAll('\\', '/')).sort();
  const out = [];
  for (const f of files) readFileSync(join(ROOT, f), 'utf8').split(/\r?\n/).forEach((l, i) => { if (l.includes(symbol)) out.push(f + ':' + (i + 1) + ':' + l); });
  return out.join('\n');
};

const benchReport = () => JSON.parse(readFileSync(join(ROOT, 'bench', 'results', 'offline.json'), 'utf8'));

const GENERATORS = {
  'checkout-demo': () => demo(),
  'checkout-compare': () => demo('--compare'),
  'subscriptions-demo': () => demo('--example', 'subscriptions'),
  'checkout-grep': () => grep('canOrder', 'examples/checkout'),
  'bench-table': () => renderBenchTable(benchReport()),
};

test('README: every checked excerpt is marked, and every marker has a generator', () => {
  const md = readme();
  const found = [...md.matchAll(/<!-- check:([a-z-]+):start -->/g)].map((m) => m[1]);
  assert.deepEqual(found.slice().sort(), Object.keys(GENERATORS).sort(), 'the marked blocks and the checked blocks must be the same set');
  for (const name of found) assert.ok(md.includes('<!-- check:' + name + ':end -->'), 'missing end marker for ' + name);
});

for (const [name, generate] of Object.entries(GENERATORS)) {
  test('README: the ' + name + ' excerpt is exactly what the repository produces today', () => {
    const expected = norm(generate());
    const actual = block(name);
    if (actual !== expected) {
      const a = actual.split('\n'); const e = expected.split('\n');
      const i = a.findIndex((l, k) => l !== e[k]);
      assert.fail('README drift in ' + name + ' at line ' + (i + 1) + '\n  README: ' + JSON.stringify(a[i] ?? '(missing)') + '\n  actual: ' + JSON.stringify(e[i] ?? '(extra)') + '\nRe-run the demo and paste the block again; do not hand-edit it.');
    }
  });
}

test('README: the grep excerpt really misses the call site, which is the point of the section', () => {
  const block_ = block('checkout-grep');
  assert.ok(block_.includes('examples/checkout/archive/policy.js:1:'), 'the decoy is present in a text search');
  assert.ok(block_.includes('examples/checkout/shop/policy.js:1:'), 'the live rule is present in a text search');
  assert.ok(!block_.includes('app/checkout.js:4'), 'a text search for the symbol cannot show the call on line 4 under the alias permitted');
  assert.equal(block_.split('\n').length, 10, 'ten matching lines across six files');
  assert.equal(new Set(block_.split('\n').map((l) => l.split(':')[0])).size, 6, 'six files');
});

test('README: every transcript excerpt fits the terminal width the demo generates for', async () => {
  const { TRANSCRIPT_WIDTH } = await import('../scripts/demo.mjs');
  for (const name of ['checkout-demo', 'checkout-compare', 'subscriptions-demo']) {
    for (const line of block(name).split('\n')) assert.ok(line.length <= TRANSCRIPT_WIDTH, name + ' line is ' + line.length + ' columns: ' + line);
  }
});

test('README: the benchmark block reports the committed gates and the shipped selector', () => {
  const text = block('bench-table');
  const report = benchReport();
  assert.ok(report.allPass, 'the committed offline report must be all-pass to be shown on the front page');
  const g = report.gates;
  assert.ok(text.includes('gold ' + g.gold.pass + '/' + g.gold.total), text);
  assert.ok(text.includes('broken ' + g.broken.pass + '/' + g.broken.total), text);
  assert.ok(text.includes('unseen ' + g.unseen.pass + '/' + g.unseen.total), text);
  assert.ok(text.includes('caps ' + g.caps.pass + '/' + g.caps.total), text);
  assert.ok(/workbench_context \(shipped\)\s+1\.000\s+0\.000/.test(text), 'the shipped row must be the measured default selector: ' + text);
  assert.ok(text.includes('simulated scan, everything'), 'the legacy rows must stay labelled as a simulation');
});

test('README: no fenced line passes 96 columns except the real git grep output', async () => {
  const { TRANSCRIPT_WIDTH } = await import('../scripts/demo.mjs');
  const md = readme();
  const grepText = block('checkout-grep');
  const long = [];
  let inFence = false;
  for (const line of md.split('\n')) {
    if (/^```/.test(line)) { inFence = !inFence; continue; }
    if (!inFence || grepText.includes(line)) continue;
    if (line.length > TRANSCRIPT_WIDTH) long.push(line.length + ': ' + line);
  }
  assert.deepEqual(long, [], 'lines wider than ' + TRANSCRIPT_WIDTH + ' columns');
});

test('README: the DSH request example is valid JSON with only fields the tool accepts', () => {
  const md = readme();
  const m = md.match(/```json\n(\{[^\n]*\})\n```/);
  assert.ok(m, 'README must show a DSH request example as a json block');
  const req = JSON.parse(m[1]);
  const accepted = new Set(['anchor', 'symbol', 'line', 'character', 'intent', 'maxFiles', 'maxBytes', 'maxExcerptLines', 'contextLines', 'maxCandidates', 'includeMentions']);
  for (const k of Object.keys(req)) assert.ok(accepted.has(k), 'field ' + k + ' is not accepted by the tool');
  assert.equal(req.anchor, 'app/checkout.js');
  assert.equal(req.symbol, 'canOrder');
  assert.ok(['change', 'read', 'test'].includes(req.intent), 'intent must be one of the tool enum values');
  assert.ok(Number.isInteger(req.maxFiles) && req.maxFiles > 0);
  assert.ok(Number.isInteger(req.maxBytes) && req.maxBytes > 0);
});

test('README: clone URL, install tarball name and the package manifest agree', () => {
  const md = readme();
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const cloneUrl = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
  assert.ok(md.includes(cloneUrl), 'README clone URL must be the repository URL from package.json');
  assert.ok(md.includes('dsh-workbench-context-' + pkg.version + '.tgz'), 'README install command must name the tarball of the current version');
  assert.ok(md.includes('npm test') && md.includes('node bench/offline.mjs'), 'README must show how to evaluate the repo');
});
