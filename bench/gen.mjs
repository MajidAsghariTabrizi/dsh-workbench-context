// Deterministic synthetic workspaces with a planted, independently recorded oracle.
// Nothing here is tuned by the selector: the generator decides where a symbol lives and who
// imports it, then the selector is scored against that record.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pad = (n) => String(n).padStart(2, '0');

function extras(tree, rng, tag) {
  tree['.env'] = 'API_TOKEN=not-a-real-secret-' + tag;
  tree['dist/gen.ts'] = 'export const generated = 1; // ' + tag;
  tree['node_modules/dep/index.js'] = 'export const dep = 1;';
  tree['.ssh/id_rsa'] = '-----BEGIN PRIVATE KEY-----';
  tree['vendor/x/go.go'] = 'package x';
  tree['assets/logo.ts'] = 'export const bytes = "' + '\u0000'.repeat(8) + '";';
  tree['docs/big.ts'] = 'export const big = "' + 'y'.repeat(1_200_000) + '";';
  return tree;
}

export function genTs(seed, targets = 10, P = 8) {
  const rng = mulberry32(seed);
  const tree = { 'package.json': JSON.stringify({ name: '@wb/root', private: true, workspaces: ['packages/*'], devDependencies: { typescript: '5.6.3' }, scripts: { test: 'node --test "packages/*/src/**/*.test.ts"' } }) };
  const oracle = [];
  const fnName = (p, k) => 'fn' + pad(p) + '_' + k;
  for (let p = 1; p <= P; p++) {
    const base = 'packages/p' + pad(p);
    tree[base + '/package.json'] = JSON.stringify({ name: '@wb/p' + pad(p), main: 'src/index.ts' });
    const deep = 'deep' + pad(p);
    const f1 = fnName(p, 'a'), f2 = fnName(p, 'b');
    tree[base + '/src/rules/deep/owner.ts'] = 'export interface Cart { items: string[]; total: number; }\n/** Deep rule ' + p + '. */\nexport function ' + deep + '(cart: Cart): boolean {\n  if (!cart || cart.items.length === 0) return false;\n  return cart.total >= 0;\n}';
    tree[base + '/src/rules/deep/owner.test.ts'] = "import { test } from 'node:test';\nimport { " + deep + " } from './owner.ts';\ntest('empty', () => { if (' + deep + '({ items: [], total: 0 })) throw new Error('x'); });";
    tree[base + '/src/core/module1.ts'] = 'export function ' + f1 + '(n: number): number { return n * 2; }\nexport function ' + f2 + '(n: number): number { return n * 3; }';
    tree[base + '/src/core/module1.test.ts'] = "import { test } from 'node:test';\nimport { " + f1 + ", " + f2 + " } from './module1.ts';\ntest('doubles', () => { if (" + f1 + "(2) !== 4) throw new Error('x'); });";
    tree[base + '/src/index.ts'] = "export { " + f1 + ', ' + f2 + " } from './core/module1';\nexport { " + deep + " } from './rules/deep/owner';";
    tree[base + '/src/notes.ts'] = '// TODO: revisit ' + deep + ' and ' + f1 + ' one day (comment only)\nexport const NOTES = 1;';
    if (p % 3 === 0) tree[base + '/src/shadow.ts'] = '// Same name, different meaning.\nexport function ' + deep + '(x: unknown) { return x !== null; }';
  }
  // Plant targets: cross-package callers (some aliased) and test files that use the alias.
  for (let t = 0; t < targets; t++) {
    const p = 1 + Math.floor(rng() * P);
    const deep = t % 2 === 0;
    const sym = deep ? 'deep' + pad(p) : fnName(p, 'a');
    const owner = 'packages/p' + pad(p) + (deep ? '/src/rules/deep/owner.ts' : '/src/core/module1.ts');
    const expectedCallers = [], expectedTests = [owner.replace(/([^.]+)\.ts$/, '$1.test.ts')];
    const nCallers = 1 + Math.floor(rng() * 3);
    for (let c = 0; c < nCallers; c++) {
      const q = 1 + Math.floor(rng() * P);
      if (q === p) continue;
      const file = 'packages/p' + pad(q) + '/src/consumer_t' + (t + 1) + '_c' + c + '.ts';
      const alias = rng() < 0.5 ? sym + 'Alias' + q : null;
      tree[file] = 'import { ' + sym + (alias ? ' as ' + alias : '') + " } from '@wb/p" + pad(p) + "';\nexport function use" + c + '(cart) {\n  return ' + (alias ?? sym) + '(cart);\n}';
      expectedCallers.push(file);
      if (rng() < 0.4) { const tf = file.replace('\.ts$', '.test.ts'); tree[tf] = "import { test } from 'node:test';\nimport { " + sym + (alias ? ' as ' + alias : '') + " } from '@wb/p" + pad(p) + "';\ntest('alias', () => { if (typeof " + (alias ?? sym) + " !== 'function') throw new Error('x'); });"; expectedTests.push(tf); }
    }
    oracle.push({ id: 'ts-' + pad(t + 1), lang: 'ts', symbol: sym, anchor: expectedCallers[0], owner, ownerLine: deep ? 3 : 1, callers: expectedCallers, tests: expectedTests, forbidden: ['packages/p' + pad(p) + '/src/notes.ts', ...(p % 3 === 0 && deep ? ['packages/p' + pad(p) + '/src/shadow.ts'] : [])] });
  }
  return { tree: extras(tree, rng, 'ts'), oracle };
}

export function genPy(seed, targets = 8) {
  const rng = mulberry32(seed);
  const tree = { 'pyproject.toml': '[project]\nname = "wb-root"\n' };
  const oracle = [];
  const P = 6;
  for (let p = 1; p <= P; p++) {
    const base = 'pkg' + pad(p);
    tree[base + '/__init__.py'] = '';
    const f = 'rule' + pad(p);
    tree[base + '/rules.py'] = '"""Rules ' + p + '."""\n\n\ndef ' + f + '(cart):\n    """Return True when the cart may be ordered."""\n    return bool(cart) and cart.get("total", 0) >= 0\n';
    tree[base + '/tests/__init__.py'] = '';
    tree[base + '/tests/test_rules.py'] = 'from ' + base + '.rules import ' + f + '\n\n\ndef test_' + f + '():\n    assert ' + f + '({"total": 1})\n';
    tree[base + '/notes.py'] = '# TODO: revisit ' + f + ' (comment only)\nNOTES = 1\n';
    if (p % 2 === 0) tree[base + '/shadow.py'] = 'def ' + f + '(items):\n    return len(items) > 0\n';
  }
  for (let t = 0; t < targets; t++) {
    const p = 1 + Math.floor(rng() * P);
    const sym = 'rule' + pad(p);
    const owner = 'pkg' + pad(p) + '/rules.py';
    const callers = [], tests = ['pkg' + pad(p) + '/tests/test_rules.py'];
    const n = 1 + Math.floor(rng() * 2);
    for (let c = 0; c < n; c++) {
      const q = 1 + Math.floor(rng() * P);
      if (q === p) continue;
      const alias = rng() < 0.5 ? sym + '_alias' : null;
      const file = 'pkg' + pad(q) + '/consumer_t' + (t + 1) + '_c' + c + '.py';
      tree[file] = 'from pkg' + pad(p) + '.rules import ' + sym + (alias ? ' as ' + alias : '') + '\n\n\ndef use' + c + '(cart):\n    return ' + (alias ?? sym) + '(cart)\n';
      callers.push(file);
    }
    oracle.push({ id: 'py-' + pad(t + 1), lang: 'python', symbol: sym, anchor: callers[0], owner, ownerLine: 4, callers, tests, forbidden: ['pkg' + pad(p) + '/notes.py', ...(p % 2 === 0 ? ['pkg' + pad(p) + '/shadow.py'] : [])] });
  }
  return { tree: extras(tree, rng, 'py'), oracle };
}

export function genGo(seed, targets = 6) {
  const rng = mulberry32(seed);
  const tree = {};
  const oracle = [];
  const P = 5;
  for (let p = 1; p <= P; p++) {
    const base = 'svc' + pad(p);
    const mod = 'wb.example.com/' + base;
    tree[base + '/go.mod'] = 'module ' + mod + '\n\ngo 1.22\n';
    const f = 'Validate' + pad(p);
    tree[base + '/rules.go'] = 'package ' + base + '\n\n// ' + f + ' reports whether a cart may be ordered.\nfunc ' + f + '(cart map[string]int) bool {\n\treturn cart["total"] >= 0\n}\n';
    tree[base + '/rules_test.go'] = 'package ' + base + '\n\nimport "testing"\n\nfunc Test' + f + '(t *testing.T) {\n\tif !' + f + '(map[string]int{"total": 1}) {\n\t\tt.Fatal("expected valid")\n\t}\n}\n';
    tree[base + '/notes.go'] = 'package ' + base + '\n\n// TODO: revisit ' + f + ' (comment only)\n';
    if (p % 2 === 1) tree[base + '/internal/shadow/shadow.go'] = 'package shadow§n§nfunc ' + f + '() {}§n';
  }
  for (let t = 0; t < targets; t++) {
    const p = 1 + Math.floor(rng() * P);
    const sym = 'Validate' + pad(p);
    const base = 'svc' + pad(p);
    const owner = base + '/rules.go';
    const callers = [], tests = [base + '/rules_test.go'];
    const n = 1 + Math.floor(rng() * 2);
    for (let c = 0; c < n; c++) {
      const q = 1 + Math.floor(rng() * P);
      if (q === p) continue;
      const qb = 'svc' + pad(q);
      const alias = rng() < 0.5 ? 'rules' + q : null;
      const file = qb + '/consumer_t' + (t + 1) + '_c' + c + '.go';
      tree[file] = 'package ' + qb + '\n\nimport ' + (alias ? alias + ' ' : '') + '"wb.example.com/' + base + '"\n\nfunc Use' + c + '(cart map[string]int) bool {\n\treturn ' + (alias ?? base) + '.' + sym + '(cart)\n}\n';
      callers.push(file);
    }
    oracle.push({ id: 'go-' + pad(t + 1), lang: 'go', symbol: sym, anchor: callers[0], owner, ownerLine: 4, callers, tests, forbidden: [base + '/notes.go'] });
  }
  return { tree: extras(tree, rng, 'go'), oracle };
}

export const GOLD = () => [genTs(101, 10), genPy(202, 10), genGo(303, 10)];
export const UNSEEN = () => [genTs(777, 4), genPy(778, 4), genGo(779, 4)];
