// A MODEL of the earlier Workbench v5 index/lsp/dependencies budget order, written from that
// private source (not vendored here; the relevant lines are quoted below so the claim can be
// checked without it):
//   repository index, listing: the breadth-first walk stops at maxFiles BEFORE the path sort
//   repository index, readInputs: slices the first maxFiles and walks bytes in path order
//   lsp client, symbol query: a post-hoc substring filter over what had already been read
// This is a SIMULATED legacy scan order, not the legacy code itself: it reproduces the ordering
// that this benchmark measures. The earlier `select` operation already ranked first.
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
