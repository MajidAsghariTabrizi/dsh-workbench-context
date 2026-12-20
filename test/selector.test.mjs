import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, DEFAULT_LIMITS } from '../lib/indexer.mjs';
import { selectContext, DEFAULT_QUERY_LIMITS } from '../lib/selector.mjs';
import { memFs, legacyOrderSelect } from './memfs.mjs';
import { shopTree } from './fixtures.mjs';


const OWNER = 'packages/zeta/src/rules/deep/owner.ts';
const FORBIDDEN = ['packages/aaa/src/distractor.ts', 'packages/gamma/src/other.ts', 'packages/gamma/src/other.test.ts', 'packages/uni/src/module with ünicode.ts', 'dist/gen.ts', 'node_modules/dep/index.ts', '.env', 'packages/beta/src/huge.ts'];
const REQUIRED = [OWNER, 'packages/zeta/src/index.ts', 'packages/beta/src/checkout.ts', 'packages/beta/src/checkout.test.ts', 'packages/zeta/src/rules/deep/owner.test.ts'];

async function indexed(overrides = {}) {
  return buildIndex(memFs(shopTree()), '', {}, { ...overrides });
}
const paths = (r) => r.evidence.map((e) => e.path);

test('FAILING FIRST: a traversal-order selector with a one-file cap returns the distractor and loses the owner; the ranked selector returns the owner', async () => {
  const index = await indexed();
  assert.equal(index.files.has(OWNER), true, 'owner is indexed (late in traversal order)');
  const order = [...index.files.keys()];
  assert.ok(order.indexOf('packages/aaa/src/distractor.ts') < order.indexOf(OWNER), 'distractor precedes owner in traversal order');
  const legacy = legacyOrderSelect(index, 'canOrder', 1);
  assert.deepEqual(legacy, ['packages/aaa/src/distractor.ts'], 'legacy one-file cap returns the comment-only distractor instead of the owner');
  const legacyLoose = order.slice(0, 4).filter((p) => index.files.get(p).text?.includes('canOrder'));
  assert.ok(legacyLoose.includes('packages/aaa/src/distractor.ts') && !legacyLoose.includes(OWNER), 'legacy loose cap returns the comment-only distractor and callers but not the owner: ' + JSON.stringify(legacyLoose));
  const r = selectContext(index, { anchor: 'packages/beta/src/checkout.ts', symbol: 'canOrder' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.definition.path, OWNER);
  assert.equal(paths(r)[0], OWNER, 'the definition is the top-ranked evidence');
});

test('REGRESSION: an import statement is not a use; the reason cites the calling line, not the binding line', async () => {
  const tree = {
    'src/policy.js': 'export function canOrder(cart) {\n  return cart.items.length > 0\n}\n',
    'src/unused.js': 'import { canOrder } from "./policy.js"\nexport const label = "canOrder"\n',
    'src/used.js': 'import { canOrder as permitted } from "./policy.js"\n\nexport function run(cart) {\n  return permitted(cart)\n}\n',
  };
  const index = await buildIndex(memFs(tree), '', {}, {});
  const r = selectContext(index, { anchor: 'src/used.js', symbol: 'canOrder' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.definition.path, 'src/policy.js');
  const got = r.evidence.map((e) => e.path);
  assert.ok(!got.includes('src/unused.js'), 'a file that only imports the name is not a caller: ' + JSON.stringify(got));
  const caller = r.evidence.find((e) => e.path === 'src/used.js');
  assert.ok(caller, 'the alias use is a caller');
  assert.equal(caller.kind, 'caller');
  assert.equal(caller.alias, 'permitted');
  assert.match(caller.reason, /uses it at line 4$/, 'the reason must cite the call line: ' + caller.reason);
  assert.ok(caller.ranges.some((x) => x.startLine <= 4 && x.endLine >= 4), 'the excerpt covers the call line: ' + JSON.stringify(caller.ranges));
});

test('normal budget: definition, alias caller, barrel importer and tests; distractors excluded; shadows declared', async () => {
  const index = await indexed();
  const r = selectContext(index, { anchor: 'packages/beta/src/checkout.ts', symbol: 'canOrder', intent: 'change' }, {});
  const got = paths(r);
  for (const p of REQUIRED) assert.ok(got.includes(p), 'required evidence missing: ' + p + ' got ' + JSON.stringify(got));
  for (const p of FORBIDDEN) assert.ok(!got.includes(p), 'forbidden distractor disclosed: ' + p);
  const caller = r.evidence.find((e) => e.path === 'packages/beta/src/checkout.ts');
  assert.equal(caller.kind, 'caller'); assert.equal(caller.alias, 'validateOrder'); assert.equal(caller.via, 'packages/zeta/src/index.ts');
  assert.match(caller.reason, /as validateOrder/);
  assert.equal(r.evidence.find((e) => e.path === 'packages/zeta/src/index.ts').kind, 'importer');
  assert.deepEqual(new Set(r.tests), new Set(['packages/zeta/src/rules/deep/owner.test.ts', 'packages/beta/src/checkout.test.ts']));
  assert.deepEqual(r.aliases, ['validateOrder']);
  // Plan commands run from the workspace root: every path in them is workspace-relative.
  const testCmd = r.plan.find((p) => p.step === 'test')?.cmd ?? '';
  assert.match(testCmd, /^node --test packages\/zeta\/src\/rules\/deep\/owner\.test\.ts/, 'test command uses the workspace-relative path: ' + testCmd);
  assert.ok(r.plan.every((p) => p.status === 'planned'), 'nothing is claimed as executed');
  assert.ok(r.shadowed.some((s) => s.path === 'packages/gamma/src/other.ts' && /another file/.test(s.reason)));
  assert.ok(r.shadowed.some((s) => s.path === 'packages/uni/src/module with ünicode.ts'), 'unicode path handled');
  assert.equal(r.definition.startLine, 3); assert.equal(r.definition.endLine, 6);
  assert.equal(r.usage.files, r.evidence.length); assert.ok(r.usage.files <= DEFAULT_QUERY_LIMITS.maxFiles);
  assert.ok(r.usage.bytes <= DEFAULT_QUERY_LIMITS.maxBytes, 'bytes ' + r.usage.bytes);
  assert.ok(r.plan.some((p) => p.step === 'search' && /validateOrder/.test(p.cmd)), 'alias search step');
  assert.ok(r.plan.some((p) => p.step === 'test' && /checkout\.test\.ts|owner\.test\.ts/.test(p.cmd)));
  assert.equal(r.plan.at(-1).step, 'verify', 'verify is a plan');
  assert.equal(r.partial, false);
});

test('file caps: 0, 1 and normal limits are respected with explicit omissions', async () => {
  const index = await indexed();
  const zero = selectContext(index, { symbol: 'canOrder' }, { limits: { maxFiles: 0 } });
  assert.equal(zero.ok, true); assert.deepEqual(zero.evidence, []); assert.ok(zero.warnings.some((w) => w.startsWith('ZERO_FILE_LIMIT'))); assert.equal(zero.definition.path, OWNER);
  const one = selectContext(index, { symbol: 'canOrder' }, { limits: { maxFiles: 1 } });
  assert.deepEqual(paths(one), [OWNER]); assert.equal(one.partial, true); assert.ok(one.partialReasons.includes('file-limit:' + one.omitted.fileLimit));
  const two = selectContext(index, { symbol: 'canOrder' }, { limits: { maxFiles: 2 } });
  assert.equal(two.usage.files, 2); assert.deepEqual(paths(two).slice(0, 1), [OWNER]);
  const big = selectContext(index, { symbol: 'canOrder' }, { limits: { maxFiles: 50, maxBytes: 100000 } });
  assert.ok(big.usage.files >= REQUIRED.length);
});

test('byte cap: items that do not fit are skipped, the budget is never exceeded, omissions are counted', async () => {
  const index = await indexed();
  const r = selectContext(index, { symbol: 'canOrder' }, { limits: { maxBytes: 260 } });
  assert.ok(r.usage.bytes <= 260, 'bytes ' + r.usage.bytes);
  assert.ok(r.omitted.byteLimit > 0); assert.equal(r.partial, true);
  const tight = selectContext(index, { symbol: 'canOrder' }, { limits: { maxBytes: 0 } });
  assert.equal(tight.usage.bytes, 0); assert.ok(tight.warnings.some((w) => w.startsWith('ZERO_BYTE_LIMIT')));
});

test('position and anchor-primary symbol resolution; windows separators accepted', async () => {
  const index = await indexed();
  const atUse = selectContext(index, { anchor: 'packages\\beta\\src\\checkout.ts', line: 3, character: 8 });
  assert.equal(atUse.ok, true); assert.equal(atUse.symbol, 'validateOrder'); assert.equal(atUse.symbolSource, 'position');
  assert.equal(atUse.definition, null, 'the alias itself has no definition; it is reported, not faked');
  const atOwner = selectContext(index, { anchor: OWNER });
  assert.equal(atOwner.symbol, 'canOrder'); assert.equal(atOwner.symbolSource, 'anchor-primary');
  const atBlank = selectContext(index, { anchor: 'packages/beta/src/checkout.ts', line: 2, character: 40 });
  assert.equal(atBlank.symbolSource, 'anchor-primary', 'a position past the end of the line falls back to the anchor primary');
});

test('errors: missing anchor, escaping anchor, invalid limits, unreadable anchor', async () => {
  const index = await indexed();
  assert.equal(selectContext(index, { anchor: 'nope.ts', symbol: 'canOrder' }).error.code, 'ANCHOR_NOT_FOUND');
  assert.equal(selectContext(index, { anchor: '../outside.ts' }).error.code, 'INVALID_ARGS');
  assert.equal(selectContext(index, { anchor: 'C:/x.ts' }).error.code, 'INVALID_ARGS');
  assert.equal(selectContext(index, { symbol: 'canOrder' }, { limits: { maxFiles: -1 } }).error.code, 'INVALID_LIMITS');
  assert.equal(selectContext(index, {}).error.code, 'INVALID_ARGS');
  const unread = selectContext(index, { anchor: 'packages/beta/src/huge.ts' });
  assert.equal(unread.error.code, 'ANCHOR_UNREAD');
});

test('index bounds: vendored, secret, symlinked and oversized files are skipped and counted; traversal stops on limits', async () => {
  const tree = shopTree();
  tree['packages/link'] = { dir: true, symlink: true };
  tree['packages/link/inside.ts'] = 'export function canOrder() {}';
  const index = await buildIndex(memFs(tree), '', {});
  assert.equal(index.files.has('dist/gen.ts'), false); assert.equal(index.files.has('node_modules/dep/index.ts'), false);
  assert.equal(index.files.has('packages/link/inside.ts'), false);
  assert.equal(index.stats.skipped.vendored, 2); assert.equal(index.stats.skipped.secret, 1); assert.equal(index.stats.skipped.denied, 1);
  assert.equal(index.files.get('packages/beta/src/huge.ts').unread, 'tooLarge');
  const limited = await buildIndex(memFs(shopTree()), '', { maxFiles: 3 });
  assert.equal(limited.files.size, 3); assert.equal(limited.stats.stopped, 'files');
  const r = selectContext(limited, { symbol: 'canOrder' });
  assert.equal(r.partial, true); assert.ok(r.partialReasons.some((x) => x.startsWith('index-stopped:')));
  const timed = await buildIndex(memFs(shopTree()), '', { maxElapsedMs: -1 });
  assert.equal(timed.stats.stopped, 'time');
});

test('cancellation: an aborted signal stops the walk and yields a partial, never a throw', async () => {
  const ac = new AbortController(); ac.abort();
  const index = await buildIndex(memFs(shopTree()), '', {}, { signal: ac.signal });
  assert.equal(index.stats.stopped, 'aborted');
  const r = selectContext(index, { symbol: 'canOrder' });
  assert.equal(r.ok, true); assert.equal(r.partial, true);
});

test('stale edits: a rebuilt index reflects changed line numbers (no hidden cache)', async () => {
  const fs = memFs(shopTree());
  const before = selectContext(await buildIndex(fs, ''), { symbol: 'canOrder' });
  assert.equal(before.definition.startLine, 3);
  fs.set(OWNER, '// new header comment\n' + shopTree()[OWNER]);
  const after = selectContext(await buildIndex(fs, ''), { symbol: 'canOrder' });
  assert.equal(after.definition.startLine, 4);
});

test('determinism and cost accounting: identical output across runs; edges considered are reported', async () => {
  const ix = await indexed();
  const a = selectContext(ix, { symbol: 'canOrder' });
  const b = selectContext(await indexed(), { symbol: 'canOrder' });
  const stable = (r) => { const { elapsedMs, ...stats } = r.stats; return JSON.stringify({ ...r, stats }); };
  assert.equal(stable(a), stable(b), 'output is byte-identical for a fixed index; only the measured elapsedMs may differ');
  assert.equal(typeof a.stats.elapsedMs, 'number');
  assert.ok(a.stats.edgesConsidered >= 1); assert.ok(a.stats.itemsRanked >= 4); assert.ok(a.stats.elapsedMs >= 0);
  assert.equal(a.stats.files, ix.files.size, 'stats.files is the number of indexed files, not zero');
});

test('semantic upgrade: LSP definition and references outrank static evidence and are labelled verified', async () => {
  const index = await indexed();
  const r = selectContext(index, { anchor: 'packages/beta/src/checkout.ts', symbol: 'canOrder' }, { semantic: { canOrder: { definition: { path: 'packages/uni/src/module with ünicode.ts', line: 1 }, references: [{ path: 'packages/gamma/src/other.test.ts', line: 2 }] } } });
  assert.equal(r.definition.path, 'packages/uni/src/module with ünicode.ts'); assert.equal(r.definition.provenance, 'lsp'); assert.equal(r.definition.confidence, 'verified');
  assert.equal(r.evidence[0].provenance, 'lsp');
  const ref = r.evidence.find((e) => e.path === 'packages/gamma/src/other.test.ts');
  assert.equal(ref.provenance, 'lsp'); assert.equal(ref.kind, 'test');
});

test('python: relative, package-relative and dotted imports resolve to files, and a package re-export is followed', async () => {
  const tree = {
    'app/use.py': 'from svc import can_access as permitted\n\ndef run(x):\n    return permitted(x)\n',
    'svc/__init__.py': 'from .policy import can_access\n',
    'svc/policy.py': 'def can_access(x):\n    return x is not None\n',
    'svc/test_policy.py': 'from .policy import can_access\n\ndef test_it():\n    assert can_access(1)\n',
    'svc/deep.py': 'from ..arch.policy import can_access\n',
    'svc/dotted.py': 'import svc.policy\nfrom svc.policy import can_access\n',
    'arch/policy.py': 'def can_access(x):\n    return True\n',
  };
  const index = await buildIndex(memFs(tree), '', {}, { anchor: 'app/use.py' });
  assert.equal(index.importsOf.get('app/use.py')[0].target, 'svc/__init__.py', 'from svc resolves to the package __init__');
  assert.equal(index.importsOf.get('svc/__init__.py')[0].target, 'svc/policy.py', 'from .policy resolves to a sibling module');
  assert.equal(index.importsOf.get('svc/deep.py')[0].target, 'arch/policy.py', 'from ..arch.policy resolves above the package');
  assert.equal(index.importsOf.get('svc/deep.py')[0].reexport, false, 'a direct import in a plain module is not a re-export');
  const dotted = index.importsOf.get('svc/dotted.py').map((e) => e.target);
  assert.deepEqual(dotted, ['svc/policy.py', 'svc/policy.py'], 'dotted absolute imports resolve through the package path');
  assert.deepEqual(index.unresolved, [], 'no import in this tree is left unresolved');
  const r = selectContext(index, { anchor: 'app/use.py', symbol: 'can_access', limits: { maxFiles: 4, maxBytes: 4000 } });
  assert.equal(r.ok, true);
  assert.equal(r.definition.path, 'svc/policy.py');
  const caller = r.evidence.find((e) => e.kind === 'caller');
  assert.equal(caller.path, 'app/use.py');
  assert.equal(caller.alias, 'permitted');
  assert.ok(r.evidence.some((e) => e.kind === 'importer' && e.path === 'svc/__init__.py'), 'the package __init__ is reported as a re-exporting importer');
  assert.ok(r.shadowed.some((s) => s.path === 'arch/policy.py'));
  assert.ok(!r.evidence.some((e) => e.path === 'arch/policy.py'));
  assert.ok(r.tests.includes('svc/test_policy.py'));
});
