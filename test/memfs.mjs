// In-memory adapter matching the indexer contract. Used by tests and the offline benchmark.
export function memFs(tree) {
  const dirs = new Map();
  const files = new Map();
  const dirEntry = (name) => ({ dir: true });
  const childMap = (dir) => dirs.get(dir) ?? dirs.set(dir, new Map()).get(dir);
  for (const [p, v] of Object.entries(tree)) {
    const parts = p.split('/');
    const name = parts.pop();
    // Register every ancestor so the traversal can descend into nested directories.
    let dir = '';
    for (const seg of parts) { childMap(dir).set(seg, childMap(dir).get(seg) ?? dirEntry(seg)); dir = dir ? dir + '/' + seg : seg; }
    if (v && typeof v === 'object' && v.dir) { childMap(parts.join('/')).set(name, v); continue; }
    files.set(p, v);
    childMap(parts.join('/')).set(name, v);
  }
  const sizeOf = (v) => (typeof v === 'string' ? Buffer.byteLength(v) : v.content.byteLength);
  const listDir = async (path) => {
    const m = dirs.get(path);
    if (!m) throw new Error('ENOENT: ' + path);
    return [...m.entries()].map(([name, v]) => ({ name, type: v && v.dir ? 'dir' : 'file', symlink: !!v?.symlink, size: v && v.dir ? 0 : sizeOf(v) }));
  };
  const readFileBytes = async (path, maxBytes) => {
    const v = files.get(path);
    if (v === undefined || v?.dir) throw new Error('ENOENT: ' + path);
    const buf = typeof v === 'string' ? Buffer.from(v, 'utf8') : v.content;
    if (buf.byteLength > maxBytes) throw new Error('TOO_LARGE');
    return new Uint8Array(buf);
  };
  const set = (path, v) => { files.set(path, v); const parts = path.split('/'); const name = parts.pop(); childMap(parts.join('/')).set(name, v); };
  return { listDir, readFileBytes, stat: async (p) => (files.has(p) ? { size: sizeOf(files.get(p)) } : undefined), set, files, dirs };
}

// A model of the legacy "budget before ranking" selectors (repo-index.mjs:31/36/42-47):
// files are taken in traversal (path) order up to the cap, and only then filtered by name.
export function legacyOrderSelect(index, symbol, maxFiles) {
  const taken = [...index.files.keys()].slice(0, maxFiles);
  return taken.filter((p) => index.files.get(p).text?.includes(symbol));
}
