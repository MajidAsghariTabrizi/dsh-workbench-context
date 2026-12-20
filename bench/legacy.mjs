// A MODEL of the legacy Workbench index/lsp/dependencies budget order, written from the
// source (Benchmark/harness-evolve/next/plugin/repo-index.mjs and lsp-client.mjs):
//   repo-index.mjs:31  the BFS listing stops at maxFiles BEFORE the path sort at :36
//   repo-index.mjs:42,45,47  readInputs slices the first maxFiles and walks bytes in path order
//   lsp-client.mjs:76  the symbol query is a post-hoc substring filter over what was read
// It is not the legacy code itself; it reproduces the ordering that matters for this benchmark.
export function legacySelect(index, symbol, { scanFiles = 8, maxBytes = 6000 } = {}) {
  const files = [...index.files.values()].filter((f) => f.text);
  const taken = files.slice(0, scanFiles);
  const hits = taken.filter((f) => f.text.includes(symbol));
  const evidence = [];
  let bytes = 0;
  for (const f of hits.sort((a, b) => a.path.localeCompare(b.path, 'en'))) {
    const text = f.text.split('\n').slice(0, 20).join('\n');
    const cost = Buffer.byteLength(f.path, 'utf8') + Buffer.byteLength(text, 'utf8');
    if (bytes + cost > maxBytes) break;
    bytes += cost;
    evidence.push({ kind: 'file', path: f.path, provenance: 'static' });
  }
  return { evidence, usage: { files: evidence.length, bytes }, definition: null, tests: [], partialReasons: [] };
}
