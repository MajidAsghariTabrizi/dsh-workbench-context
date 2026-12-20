import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, analyzeTsJs, analyzePython, analyzeGo, references, isTestPath, languageOf, blockEnd } from '../lib/languages.mjs';

const TS = [
  "import { canOrder as validateOrder } from '@shop/rules';",
  "import * as pricing from './pricing/index.ts';",
  "// canOrder mentioned in a comment only",
  "export async function canOrder(cart) {",
  "  if (!cart) return false;",
  "  return validateOrder(cart) && pricing.total(cart) > 0;",
  "}",
  "class Order {",
  "  total() { return 1 }",
  "}",
  "const MAX = 10;",
  "export { canOrder as canOrderCart } from './reexports.ts';",
  "export * from './other.ts';",
].join('\n');

test('ts/js: definitions with kinds, export flag and bounded end lines', () => {
  const { defs } = analyzeTsJs(TS);
  const byName = Object.fromEntries(defs.map((d) => [d.name, d]));
  assert.deepEqual([byName.canOrder.kind, byName.canOrder.exported, byName.canOrder.line, byName.canOrder.endLine], ['function', true, 4, 7]);
  assert.deepEqual([byName.Order.kind, byName.Order.line, byName.Order.endLine], ['class', 8, 10]);
  assert.equal(byName.total.kind, 'method');
  assert.deepEqual([byName.MAX.kind, byName.MAX.exported], ['variable', false]);
  assert.deepEqual([byName.MAX.endLine], [11], 'a brace-less declaration ends on its own line');
});

test('ts/js: imports keep aliases, re-export flags, namespace and dynamic forms', () => {
  const { imports } = analyzeTsJs(TS);
  const i0 = imports.find((i) => i.specifier === '@shop/rules');
  assert.deepEqual(i0.named, [{ imported: 'canOrder', alias: 'validateOrder' }]);
  const ns = imports.find((i) => i.specifier === './pricing/index.ts');
  assert.equal(ns.namespace, 'pricing');
  const re = imports.find((i) => i.specifier === './reexports.ts');
  assert.deepEqual([re.reexport, re.named[0]], [true, { imported: 'canOrder', alias: 'canOrderCart' }]);
  const star = imports.find((i) => i.specifier === './other.ts');
  assert.equal(star.reexport, true);
  const dyn = analyzeTsJs("const m = await import('./lazy.ts'); const r = require('./cjs.cjs');").imports;
  assert.deepEqual(dyn.map((i) => [i.specifier, i.dynamic]), [['./lazy.ts', true], ['./cjs.cjs', true]]);
});

test('ts/js: keywords and control flow are never definitions', () => {
  const { defs } = analyzeTsJs("if (x) {\n} else {\n}\nfor (const i of []) {}\nswitch (a) { case 1: break; }");
  assert.equal(defs.length, 0);
});

test('python: defs, dunder privacy, from-imports with aliases, module import alias', () => {
  const { defs, imports } = analyzePython('from .rules import canOrder as check, MAX\nimport numpy as np\ndef can_order(cart):\n    return check(cart)\n\nclass Cart:\n    pass\nLIMIT = 3\n');
  assert.deepEqual(defs.map((d) => [d.name, d.kind, d.exported, d.line, d.endLine]), [['can_order', 'python-def', true, 3, 4], ['Cart', 'python-class', true, 6, 7], ['LIMIT', 'python-const', true, 8, 8]]);
  assert.deepEqual(imports[0].named, [{ imported: 'canOrder', alias: 'check' }, { imported: 'MAX', alias: 'MAX' }]);
  assert.deepEqual([imports[1].specifier, imports[1].namespace], ['numpy', 'np']);
});

test('go: funcs, methods, types, block and single imports with aliases', () => {
  const src = ['package shop', '', 'import (', '\t"shop/rules"', '\trules2 "shop/x"', '\t_ "shop/side"', ')', '', 'import "shop/single"', '', 'func (o *Order) Total() int {', '\treturn 1', '}', 'func Total2() int { return 2 }', 'type Order struct{}', 'const Max = 3'].join('\n');
  const { defs, imports } = analyzeGo(src);
  assert.deepEqual(defs.map((d) => [d.name, d.kind, d.exported]), [['Total', 'method', true], ['Total2', 'go-func', true], ['Order', 'go-type', true], ['Max', 'go-var', true]]);
  assert.deepEqual(defs[0].endLine, 13, 'method body ends at the closing brace');
  assert.deepEqual(imports.map((i) => [i.specifier, i.namespace]), [['shop/rules', null], ['shop/x', 'rules2'], ['shop/single', null]], 'blank imports are dropped');
  const single = analyzeGo('package p\n\nimport rules4 "wb.example.com/svc03"\nimport "wb.example.com/svc01"\n').imports;
  assert.deepEqual(single.map((i) => [i.specifier, i.namespace]), [['wb.example.com/svc03', 'rules4'], ['wb.example.com/svc01', null]], 'single-line aliased and plain imports');
});

test('references: whole-word only, comment-only lines flagged, no cross-name matches', () => {
  const refs = references(TS, ['canOrder']);
  assert.deepEqual(refs.map((r) => [r.line, r.commentOnly]), [[1, false], [3, true], [4, false], [12, false]], 'the alias use on line 6 is not a textual match; the comment is flagged');
  assert.deepEqual(references(TS, ['canOrder', 'validateOrder']).map((r) => r.line), [1, 3, 4, 6, 12], 'alias names extend the match set');
  assert.deepEqual(references('const canOrders = 1; const xcanOrder = 2;', ['canOrder']), []);
  assert.equal(references('anything', []).length, 0);
});

test('test paths and language detection', () => {
  for (const p of ['pkg/a/__tests__/b.spec.ts', 'x/y_test.go', 'tests/test_a.py', 'src/a.test.tsx', 'spec/flow.py']) assert.equal(isTestPath(p), true, p);
  for (const p of ['src/a.ts', 'src/contest.ts', 'pkg/tests-helper.ts', 'go.mod']) assert.equal(isTestPath(p), false, p);
  assert.deepEqual(['a/b.tsx', 'c.py', 'd.go', 'e.mjs', 'f.txt', 'g.pyi'].map(languageOf), ['ts', 'python', 'go', 'js', null, 'python']);
});

test('python: a package __init__ re-export is flagged, a plain module import is not', () => {
  const pkg = analyze('svc/__init__.py', 'from .policy import can_access\n');
  assert.equal(pkg.imports[0].reexport, true, 'a name imported in __init__.py is the package public surface');
  const mod = analyze('svc/other.py', 'from .policy import can_access\n');
  assert.equal(mod.imports[0].reexport, false, 'a plain module import is an implementation detail, not a re-export');
});

test('blockEnd is bounded on unterminated input', () => {
  const ls = ['function f() {', '  if (x) {', '    y();'];
  assert.equal(blockEnd(ls, 1, 'function'), 3);
});
