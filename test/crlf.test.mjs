import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex } from '../lib/indexer.mjs';
import { selectContext } from '../lib/selector.mjs';
import { memFs } from './memfs.mjs';

// Regression: a Windows checkout (git's autocrlf) stores CRLF, and every analyzer anchors at the line end.
// Line endings must not decide whether an import resolves or whether a call is found.
const crlf = (s) => s.replace(/\n/g, '\r\n');

test('CRLF: a Python relative import in a CRLF file resolves, and the caller is found under its alias', async () => {
  const fs = memFs({
    'app/access.py': crlf('from subscriptions import can_access as permitted\n\nresult = permitted("paid")\n'),
    'subscriptions/__init__.py': crlf('from .policy import can_access\n'),
    'subscriptions/policy.py': crlf('def can_access(state):\n    return state == "paid"\n'),
    'subscriptions/test_policy.py': crlf('from .policy import can_access\n\ndef test_x():\n    assert can_access("paid")\n'),
  });
  const index = await buildIndex(fs, '', {}, { anchor: 'app/access.py' });
  assert.deepEqual(index.unresolved, [], 'no unresolved import in a CRLF tree');
  const r = selectContext(index, { anchor: 'app/access.py', symbol: 'can_access', intent: 'change' });
  assert.equal(r.definition?.path, 'subscriptions/policy.py');
  const caller = r.evidence.find((e) => e.kind === 'caller');
  assert.equal(caller?.path, 'app/access.py');
  assert.equal(caller?.alias, 'permitted');
  assert.ok(r.evidence.some((e) => e.kind === 'importer' && e.path === 'subscriptions/__init__.py'), 'the package __init__ is an importer');
  assert.ok(r.tests.includes('subscriptions/test_policy.py'), 'the package test is still found');
});

test('CRLF: an ES module import and a call in a CRLF file are found, and the reason cites the call line', async () => {
  const fs = memFs({
    'app/checkout.js': crlf('import { canOrder as permitted } from "../shop/index.js";\n\nexport function pay(cart) {\n  return permitted(cart);\n}\n'),
    'shop/index.js': crlf('export { canOrder } from "./policy.js";\n'),
    'shop/policy.js': crlf('export function canOrder(cart) {\n  return cart.payment === "approved";\n}\n'),
  });
  const index = await buildIndex(fs, '', {}, { anchor: 'app/checkout.js' });
  assert.deepEqual(index.unresolved, [], 'no unresolved import in a CRLF tree');
  const r = selectContext(index, { anchor: 'app/checkout.js', symbol: 'canOrder', intent: 'change' });
  assert.equal(r.definition?.path, 'shop/policy.js');
  const caller = r.evidence.find((e) => e.kind === 'caller');
  assert.equal(caller?.alias, 'permitted');
  assert.ok(/line 4/.test(caller?.reason ?? ''), 'the reason names the call line: ' + caller?.reason);
  assert.ok(!/\r/.test(index.files.get('app/checkout.js').text), 'text is normalized on read');
});

test('CRLF: line numbers are unchanged by the normalization, so evidence lines still point at the same source', async () => {
  const lfText = 'const x = 1;\n\nexport function f() {\n  return 2;\n}\n';
  const lf = memFs({ 'a.js': lfText });
  const withCrlf = memFs({ 'a.js': crlf(lfText) });
  const a = await buildIndex(lf, '', {});
  const b = await buildIndex(withCrlf, '', {});
  assert.deepEqual(b.files.get('a.js').facts.defs[0], a.files.get('a.js').facts.defs[0], 'the definition range is identical');
  assert.equal(b.files.get('a.js').text, a.files.get('a.js').text, 'the normalized text is identical');
  assert.equal(a.files.get('a.js').size, Buffer.byteLength(lfText), 'the LF size is the on-disk byte size');
  assert.equal(b.files.get('a.js').size, Buffer.byteLength(crlf(lfText)), 'the CRLF size is the on-disk byte size, not the normalized length');
});
