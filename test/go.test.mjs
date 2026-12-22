import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGo } from '../lib/languages.mjs';
import { buildIndex } from '../lib/indexer.mjs';
import { selectContext } from '../lib/selector.mjs';
import { memFs } from './memfs.mjs';

// The shape of go-chi/chi@71307f9: the definition and a same-package call, plus a
// middleware package whose files import the module by its package path.
const CHI_TREE = {
  'go.mod': 'module github.com/go-chi/chi/v5\n\ngo 1.21\n',
  'context.go': 'package chi\n\nimport (\n\t"context"\n\t"net/http"\n)\n\n// NewRouteContext returns a new routing Context object.\nfunc NewRouteContext() *Context {\n\treturn &Context{}\n}\n\ntype Context struct{}\n',
  'mux.go': 'package chi\n\n// or make a NewRouteContext().\nfunc (mx *Mux) routeHTTP() *Context {\n\treturn NewRouteContext()\n}\n\ntype Mux struct{}\n',
  'mux_test.go': 'package chi\n\nimport "testing"\n\nfunc TestRoute(t *testing.T) {\n\trctx := NewRouteContext()\n\tif rctx == nil {\n\t\tt.Fatal("nil")\n\t}\n}\n',
  'middleware/get_head.go': 'package middleware\n\nimport (\n\t"github.com/go-chi/chi/v5"\n\t"net/http"\n)\n\nfunc GetHead(h http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {\n\t\ttctx := chi.NewRouteContext()\n\t})\n}\n',
  'middleware/get_head_test.go': 'package middleware\n\nimport (\n\t"github.com/go-chi/chi/v5"\n\t"net/http/httptest"\n\t"testing"\n)\n\nfunc TestGetHead(t *testing.T) {\n\tw := httptest.NewRecorder()\n\t_ = w\n}\n',
};

test('go: a block import records the real line of each imported package', () => {
  const facts = analyzeGo(CHI_TREE['context.go']);
  assert.deepEqual(facts.imports.map((i) => [i.specifier, i.line]), [['context', 4], ['net/http', 5]]);
  const single = analyzeGo('package x\n\nimport "testing"\n');
  assert.deepEqual(single.imports.map((i) => [i.specifier, i.line]), [['testing', 3]]);
});

test('REGRESSION: a same-package Go caller is found without an import edge (chi mux.go:55)', async () => {
  const index = await buildIndex(memFs(CHI_TREE), '', {}, { anchor: 'mux.go' });
  const r = selectContext(index, { anchor: 'mux.go', symbol: 'NewRouteContext', intent: 'change' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.definition.path, 'context.go');
  const caller = r.evidence.find((e) => e.path === 'mux.go' && e.kind === 'caller');
  assert.ok(caller, 'the same-package call is a caller: ' + JSON.stringify(r.evidence.map((e) => [e.kind, e.path])));
  assert.match(caller.reason, /same-package call at line 5$/, caller.reason);
  assert.ok(caller.ranges.some((x) => x.startLine <= 5 && x.endLine >= 5));
  const imported = r.evidence.find((e) => e.path === 'middleware/get_head.go');
  assert.ok(imported, 'the cross-package call through the module import is still a caller');
});

test('REGRESSION: a package test that imports the module without naming the symbol is not evidence, and partial carries a reason', async () => {
  const index = await buildIndex(memFs(CHI_TREE), '', {}, { anchor: 'mux.go' });
  const r = selectContext(index, { anchor: 'mux.go', symbol: 'NewRouteContext', intent: 'change' }, {});
  assert.ok(!r.evidence.some((e) => e.path === 'middleware/get_head_test.go'), 'a middleware test that only imports the package is not evidence for this symbol');
  assert.ok(r.evidence.some((e) => e.path === 'mux_test.go' && e.kind === 'test'), 'the same-package test that references the symbol is evidence');
  assert.equal(r.partial, false, 'nothing was dropped, so the answer is complete: ' + JSON.stringify(r.partialReasons));
  assert.deepEqual(r.partialReasons, []);
  assert.equal(r.omitted.emptyExcerpt, 0);
});

test('a ranked item with no excerpt is counted, so partial never comes without a reason', async () => {
  const index = await buildIndex(memFs({ 'rank.ts': 'export function run() {}\n', 'caller.ts': 'run();\n' }), '', {}, { anchor: 'caller.ts' });
  const r = selectContext(index, { anchor: 'caller.ts', symbol: 'run' }, { semantic: { run: { definition: { path: 'rank.ts', line: 1 }, references: [{ path: 'caller.ts', line: 999 }] } } });
  assert.equal(r.omitted.emptyExcerpt, 1);
  assert.ok(r.partial && r.partialReasons.includes('empty-excerpt:1'), JSON.stringify(r.partialReasons));
});
