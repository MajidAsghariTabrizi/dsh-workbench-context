import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex } from '../lib/indexer.mjs';
import { selectContext } from '../lib/selector.mjs';
import { memFs } from './memfs.mjs';

// The shape of a Python package whose __init__ re-exports several names from one module
// (observed in flask@7fff56f: 32 evidence rows over 5 distinct findings).
const PY_TREE = {
  'pkg/__init__.py': 'from .helpers import get_load_dotenv\nfrom .helpers import other_a\nfrom .helpers import other_b\nfrom .helpers import other_c\n',
  'pkg/helpers.py': 'def get_load_dotenv(default=True):\n    return default\n\n\ndef other_a():\n    return 1\n\n\ndef other_b():\n    return 2\n\n\ndef other_c():\n    return 3\n',
  'pkg/app.py': 'from . import other_a\nfrom . import other_b\nfrom .helpers import get_load_dotenv\n\n\ndef run(flag):\n    return get_load_dotenv(flag)\n\n\ndef other():\n    return other_a() + other_b()\n',
  'pkg/cli.py': 'from . import other_a\nfrom .helpers import get_load_dotenv\n\n\ndef main(flag):\n    return get_load_dotenv(flag) + other_a()\n',
};

test('REGRESSION: one finding is one evidence row, whatever the number of import edges', async () => {
  const index = await buildIndex(memFs(PY_TREE), '', {}, { anchor: 'pkg/app.py' });
  const r = selectContext(index, { anchor: 'pkg/app.py', symbol: 'get_load_dotenv', intent: 'change' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.definition.path, 'pkg/helpers.py');
  const rows = r.evidence.map((e) => [e.kind, e.path, e.reason].join('|'));
  assert.equal(rows.length, new Set(rows).size, 'no duplicate [kind, path, reason] rows: ' + JSON.stringify(rows));
  const perFile = (p) => r.evidence.filter((e) => e.path === p).length;
  assert.equal(perFile('pkg/app.py'), 2, 'one row per distinct import route into pkg/app.py: ' + JSON.stringify(rows));
  assert.equal(perFile('pkg/cli.py'), 2, 'one row per distinct import route into pkg/cli.py: ' + JSON.stringify(rows));
  assert.equal(r.counts.callers, 4, 'the caller count is the number of rows, not the number of edges: ' + r.counts.callers);
  assert.ok(!r.alias, 'no invented alias');
});

test('REGRESSION: duplicates no longer spend the byte budget before real evidence fits', async () => {
  const index = await buildIndex(memFs(PY_TREE), '', {}, { anchor: 'pkg/app.py' });
  const tight = selectContext(index, { anchor: 'pkg/app.py', symbol: 'get_load_dotenv', intent: 'change' }, { limits: { maxFiles: 8, maxBytes: 900 } });
  assert.equal(tight.ok, true);
  assert.ok(tight.evidence.length >= 3, 'definition plus callers fit inside 900 bytes: ' + JSON.stringify(tight.evidence.map((e) => e.path)));
  assert.equal(tight.usage.bytes <= 900, true);
});

test('dedup preserves separate semantic reference lines in one file and drops an exact repeat', async () => {
  const index = await buildIndex(memFs({
    'rank.ts': 'export function run() {}\n',
    'caller.ts': '// two references\nrun();\n\n\n\n\n\nrun();\n',
  }), '', {}, { anchor: 'caller.ts' });
  const result = selectContext(index, { anchor: 'caller.ts', symbol: 'run' }, { semantic: {
    run: {
      definition: { path: 'rank.ts', line: 1 },
      references: [2, 8, 2].map(line => ({ path: 'caller.ts', line })),
    },
  } });
  assert.equal(result.ok, true);
  const hits = result.evidence.filter(e => e.path === 'caller.ts' && e.provenance === 'lsp');
  assert.deepEqual(hits.map(e => e.ranges[0].startLine), [2, 8]);
  assert.equal(result.partial, false);
});
