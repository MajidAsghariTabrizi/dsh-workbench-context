import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex } from '../lib/indexer.mjs';
import { selectContext } from '../lib/selector.mjs';
import { memFs } from './memfs.mjs';

// The shape of a NodeNext TypeScript workspace (observed in bandpass@5171ee2): the
// import spells the emitted `.js` name, the source file in the tree is `.ts`.
const TS_TREE = {
  'package.json': '{"name":"repro-ts","type":"module"}\n',
  'src/compile.ts': "import { rankAll } from './rank.js';\n\nexport function compile(task, items) {\n  return rankAll(task, items);\n}\n",
  'src/index.ts': "export { rankAll } from './rank.js';\n",
  'src/rank.ts': 'export function rankAll(task, items) {\n  return items.slice().sort();\n}\n',
  'test/rank.test.ts': "import { rankAll } from '../src/rank.js';\nimport assert from 'node:assert';\n\nconst out = rankAll('t', ['b', 'a']);\nassert.deepEqual(out, ['a', 'b']);\n",
};

test('REGRESSION: a TypeScript relative import that spells the emitted .js name resolves to the .ts source', async () => {
  const index = await buildIndex(memFs(TS_TREE), '', {}, { anchor: 'src/compile.ts' });
  assert.equal(index.unresolved.filter((u) => u.from === 'src/compile.ts').length, 0, 'anchors edges resolve: ' + JSON.stringify(index.unresolved.filter((u) => u.from === 'src/compile.ts')));
  const r = selectContext(index, { anchor: 'src/compile.ts', symbol: 'rankAll', intent: 'change' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.definition.path, 'src/rank.ts', 'the definition is the .ts source behind the .js specifier');
  const got = r.evidence.map((e) => e.path);
  assert.ok(got.includes('src/compile.ts'), 'the caller is found through the .js specifier: ' + JSON.stringify(got));
  assert.ok(got.includes('test/rank.test.ts'), 'the test is found through the .js specifier: ' + JSON.stringify(got));
  assert.ok(got.includes('src/index.ts'), 'the re-export barrel is found through the .js specifier: ' + JSON.stringify(got));
  const caller = r.evidence.find((e) => e.path === 'src/compile.ts');
  assert.equal(caller.kind, 'caller');
  assert.match(caller.reason, /uses it at line 4$/, caller.reason);
});

test('REGRESSION: a real neighbouring .js file still wins over an unwritten .ts twin', async () => {
  const tree = { ...TS_TREE, 'src/rank.js': 'export function rankAll(task, items) {\n  return items.slice().sort();\n}\n' };
  const index = await buildIndex(memFs(tree), '', {}, { anchor: 'src/compile.ts' });
  const r = selectContext(index, { anchor: 'src/compile.ts', symbol: 'rankAll', intent: 'change' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.definition.path, 'src/rank.js', 'the file that actually exists is the definition');
  const got = r.evidence.map((e) => e.path);
  assert.ok(got.includes('src/compile.ts'), 'the caller resolves to the real .js file: ' + JSON.stringify(got));
  assert.ok(!got.includes('src/rank.ts'), 'the un-written .ts twin is not preferred: ' + JSON.stringify(got));
  assert.deepEqual(r.shadowed.map((s) => s.path), ['src/rank.ts'], 'the .ts twin is disclosed as a same-name declaration');
});

test('emitted extensions: .js cannot stand for .mts or .cts, but .mjs and .cjs can', async () => {
  for (const [source, emitted] of [['.mts', '.mjs'], ['.cts', '.cjs']]) {
    const make = async (ext) => buildIndex(memFs({
      'src/caller.ts': `import { rankAll } from './rank${ext}';\nrankAll();\n`,
      ['src/rank' + source]: 'export function rankAll() {}\n',
    }), '', {}, { anchor: 'src/caller.ts' });
    const negative = await make('.js');
    assert.ok(negative.unresolved.some(u => u.from === 'src/caller.ts'), '.js must not resolve to ' + source);
    const positive = await make(emitted);
    const res = selectContext(positive, { anchor: 'src/caller.ts', symbol: 'rankAll' });
    assert.ok(res.evidence.some(e => e.path === 'src/caller.ts' && e.kind === 'caller'), emitted + ' should resolve to ' + source);
  }
});
