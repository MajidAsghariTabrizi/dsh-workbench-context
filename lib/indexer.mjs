// Bounded workspace indexing. Pure with respect to the host: every filesystem access goes
// through the injected adapter, so the same code runs against ctx.fs, an in-memory tree in
// tests, or a synthetic generator in the benchmark.
//
// Adapter contract (all paths are workspace-relative, '/'-separated, no '..'):
//   listDir(path)                  -> Promise<Array<{ name, type: 'file'|'dir'|'other', symlink?: boolean, size?: number }>>
//   readFileBytes(path, maxBytes)  -> Promise<Uint8Array>  (throws if the file is larger than maxBytes)
// Optional: stat(path) -> Promise<{ size, type }|undefined> when listDir omits sizes.

import { analyze, languageOf, isTestPath, extname } from './languages.mjs';

export const DEFAULT_LIMITS = Object.freeze({
  maxDirs: 5000,
  maxFiles: 20000,
  maxDepth: 32,
  maxFileSize: 1_048_576,      // 1 MiB per source file
  maxBytesRead: 16_777_216,     // 16 MiB per request
  maxElapsedMs: 4000,
  maxManifests: 400,
});

export const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next', '.nuxt', 'coverage', '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', '.ruff_cache', 'target', '.pnpm-store', '.terraform', '.serverless', 'vendor']);
const DENIED_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.secrets', 'secrets', '.credentials']);
const SECRET_FILES = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(?:\..*)?|id_rsa|id_ecdsa|id_ed25519|.*\.(?:pem|key|p12|pfx|keystore))$/i;
const MANIFESTS = new Set(['package.json', 'go.mod', 'pyproject.toml']);

const join = (dir, name) => (dir ? dir + '/' + name : name);
const norm = (p) => {
  const out = [];
  for (const part of String(p).replaceAll('\\', '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else out.push('..'); continue; }
    out.push(part);
  }
  return out.join('/');
};
const dirOf = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
export function toPosix(p) { return norm(p); }
export function isInside(rootRel, p) { return !p.startsWith('..') && !p.startsWith('/') && !/^[A-Za-z]:/.test(p); }

// Mark the secret/denied rules once so tests and the adapter share one definition.
export function isExcludedPath(path) {
  const parts = path.split('/');
  const file = parts.pop();
  if (SECRET_FILES.test(file)) return 'secret';
  // Directory names count on every segment, including the last one (a directory entry).
  const segs = [...parts, file];
  if (segs.some((d) => DENIED_DIRS.has(d))) return 'denied';
  if (segs.some((d) => SKIP_DIRS.has(d))) return 'vendored';
  return null;
}

const EXT_PROBES = {
  ts: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js'],
  js: ['.js', '.jsx', '.mjs', '.cjs', '.ts', '/index.js', '/index.ts'],
  python: ['.py', '/__init__.py'],
  go: [],
};

// TypeScript's NodeNext/ESM convention writes the *emitted* name in a relative import
// (`import { rankAll } from './rank.js'`) while the file in the workspace is `rank.ts`.
// The literal specifier does not exist, so probe the TypeScript twin of the written
// extension — only after the literal file was tried, so a real neighbouring .js file wins.
const TS_TWIN_EXT = {
  '.js': ['.ts', '.tsx', '.mts', '.cts'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};

function tsTwinOf(index, path) {
  const dot = path.lastIndexOf('.');
  if (dot <= path.lastIndexOf('/')) return null;
  const twins = TS_TWIN_EXT[path.slice(dot)];
  if (!twins) return null;
  const stem = path.slice(0, dot);
  for (const ext of twins) { const c = stem + ext; if (index.files.has(c)) return c; }
  return null;
}

// Resolve one import specifier to a workspace path, or null. Mirrors the languages' own
// rules closely enough for evidence; it is deliberately not a bundler.
export function resolveSpecifier(index, fromPath, specifier, lang) {
  if (!specifier || /^(?:https?:|data:|node:|bun:|file:)/.test(specifier)) return null;
  if (lang === 'go') {
    const mod = index.goModules.longestPrefix(specifier);
    if (!mod) return { kind: 'external', specifier };
    const rest = specifier.slice(mod.module.length).replace(/^\//, '');
    return { kind: 'go-package', dir: rest ? (mod.dir ? mod.dir + '/' + rest : rest) : (mod.dir ?? '') };
  }
  if (lang === 'python' && specifier.startsWith('.')) {
    // Python from-import: one dot per package level, then a dotted module path
    // (`from .policy import x`, `from ..archive.policy import x`).
    const lead = specifier.match(/^\.+/)[0].length;
    const rest = specifier.slice(lead);
    let base = dirOf(fromPath);
    for (let i = 1; i < lead; i++) base = dirOf(base);
    const target = rest ? norm(join(base, rest.replaceAll('.', '/'))) : base;
    if (!target) return null;
    for (const ext of EXT_PROBES.python) { const c = target + ext; if (index.files.has(c)) return { kind: 'file', path: c }; }
    return { kind: 'unresolved', path: target };
  }
  if (specifier.startsWith('.')) {
    const base = norm(join(dirOf(fromPath), specifier));
    const probes = EXT_PROBES[lang] ?? [];
    for (const ext of probes) { const c = base + ext; if (index.files.has(c)) return { kind: 'file', path: c }; }
    const viaManifest = viaPackageManifest(index, base);
    if (viaManifest) return viaManifest;
    if (lang === 'ts' || lang === 'js') { const twin = tsTwinOf(index, base); if (twin) return { kind: 'file', path: twin }; }
    return { kind: 'unresolved', path: base };
  }
  if (lang === 'python') {
    // 'a.b.c' may be a module path under the workspace root or the anchor's package root.
    const rel = specifier.replaceAll('.', '/');
    for (const root of [index.root, index.anchorPkgRoot].filter((r) => r !== null && r !== undefined)) {
      for (const cand of [rel + '.py', rel + '/__init__.py']) { const c = norm(join(root, cand)); if (index.files.has(c)) return { kind: 'file', path: c }; }
    }
    return { kind: 'external', specifier };
  }
  // TS/JS bare specifier: a workspace package (optionally with a subpath), else external.
  const cut = specifier.indexOf('/', specifier.startsWith('@') ? specifier.indexOf('/') + 1 : 0);
  const name = cut < 0 ? specifier : specifier.slice(0, cut);
  const sub = cut < 0 ? '' : specifier.slice(cut + 1);
  const pkg = index.packages.get(name);
  if (!pkg) return { kind: 'external', specifier };
  const base = sub ? pkg.dir + '/' + sub : pkg.dir;
  const probes = sub ? EXT_PROBES[lang] ?? [] : [];
  for (const ext of probes) { const c = base + ext; if (index.files.has(c)) return { kind: 'file', path: c }; }
  return viaPackageManifest(index, base) ?? { kind: 'unresolved', path: base };
}

function viaPackageManifest(index, dirOrFile) {
  if (index.files.has(dirOrFile)) return { kind: 'file', path: dirOrFile };
  const pkg = index.manifests.get(dirOrFile);
  const entry = pkg?.entry ? norm(join(dirOrFile, pkg.entry)) : null;
  if (entry && index.files.has(entry)) return { kind: 'file', path: entry };
  const idx = pkg?.entry ? null : EXT_PROBES.ts.map((e) => dirOrFile + '/index' + e).find((c) => index.files.has(c));
  return idx ? { kind: 'file', path: idx } : null;
}

function packageEntry(pkg) {
  const ex = pkg?.exports;
  const pick = (v) => typeof v === 'string' ? v : v && typeof v === 'object' ? (v.import?.default ?? v.import ?? v.default ?? v.node) : null;
  let e = ex ? (pick(ex['.'] ?? ex) ?? (typeof ex === 'string' ? ex : null)) : null;
  if (!e) e = pkg?.main ?? pkg?.module ?? null;
  return typeof e === 'string' ? e.replace(/^\.\//, '') : null;
}

class GoModules {
  constructor() { this.list = []; }
  add(module, dir) { this.list.push({ module, dir }); this.list.sort((a, b) => b.module.length - a.module.length); }
  longestPrefix(spec) { return this.list.find((m) => spec === m.module || spec.startsWith(m.module + '/')) ?? null; }
}

export async function buildIndex(fs, root, limits = {}, { signal = null, anchor = null, now = Date.now } = {}) {
  const L = { ...DEFAULT_LIMITS, ...limits };
  const started = now();
  const index = {
    root, files: new Map(), manifests: new Map(), packages: new Map(), goModules: new GoModules(),
    definitions: new Map(), importersOf: new Map(), importsOf: new Map(), unresolved: [], anchorPkgRoot: null,
    stats: { dirs: 0, files: 0, bytesRead: 0, manifests: 0, elapsedMs: 0, skipped: { dirs: 0, vendored: 0, secret: 0, denied: 0, tooLarge: 0, unsupported: 0, binary: 0, depth: 0 }, stopped: null },
  };
  const over = () => signal?.aborted ? 'aborted' : now() - started > L.maxElapsedMs ? 'time' : index.files.size >= L.maxFiles ? 'files' : index.stats.dirs >= L.maxDirs ? 'dirs' : null;
  const queue = [{ path: '', depth: 0 }];
  const manifestPaths = [];
  while (queue.length) {
    const { path: dir, depth } = queue.shift();
    if (index.stats.dirs >= L.maxDirs) { index.stats.stopped = 'dirs'; break; }
    index.stats.dirs++;
    const stop = over();
    if (stop) { index.stats.stopped = stop; break; }
    let entries;
    try { entries = await fs.listDir(dir); } catch { index.stats.skipped.dirs++; continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const e of entries) {
      const p = join(dir, e.name);
      const excl = isExcludedPath(p);
      if (excl) { index.stats.skipped[excl]++; continue; }
      if (e.type === 'dir') {
        if (e.symlink) { index.stats.skipped.denied++; continue; }
        if (depth + 1 > L.maxDepth) { index.stats.skipped.depth++; continue; }
        queue.push({ path: p, depth: depth + 1 });
        continue;
      }
      if (e.type !== 'file' || e.symlink) { index.stats.skipped.denied++; continue; }
      if (MANIFESTS.has(e.name)) { if (manifestPaths.length < L.maxManifests) manifestPaths.push(p); continue; }
      const lang = languageOf(p);
      if (!lang) { index.stats.skipped.unsupported++; continue; }
      if (index.files.size >= L.maxFiles) { index.stats.stopped = 'files'; break; }
      const size = e.size ?? (await fs.stat?.(p))?.size ?? 0;
      if (size > L.maxFileSize) { index.stats.skipped.tooLarge++; index.files.set(p, { path: p, lang, size, isTest: isTestPath(p), facts: { defs: [], imports: [] }, unread: 'tooLarge' }); continue; }
      let bytes = null;
      if (index.stats.bytesRead + size <= L.maxBytesRead) {
        try { bytes = await fs.readFileBytes(p, L.maxFileSize); index.stats.bytesRead += bytes.byteLength; }
        catch (err) { index.stats.skipped.tooLarge++; }
      } else { index.stats.skipped.tooLarge++; }
      if (!bytes) { index.files.set(p, { path: p, lang, size, isTest: isTestPath(p), facts: { defs: [], imports: [] }, unread: 'budget' }); continue; }
      if (bytes.includes(0)) { index.stats.skipped.binary++; index.files.set(p, { path: p, lang, size, isTest: isTestPath(p), facts: { defs: [], imports: [] }, unread: 'binary' }); continue; }
      // Line endings are normalized on read. Every analyzer splits on '\n' and anchors its patterns at
      // the line end, so a CRLF file (a Windows checkout with autocrlf, or a repository that stores
      // CRLF) would otherwise resolve no imports at all. Line numbers are unchanged; only the trailing
      // \r is dropped, so reported columns stay correct. The byte size recorded above is the on-disk one.
      const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/\r\n?/g, '\n');
      const facts = analyze(p, text);
      index.files.set(p, { path: p, lang, size, text, isTest: isTestPath(p), facts });
    }
  }
  // Manifests: package names (TS/JS workspace packages) and Go module roots.
  for (const mp of manifestPaths) {
    let raw;
    try { raw = new TextDecoder('utf-8', { fatal: false }).decode(await fs.readFileBytes(mp, L.maxFileSize)); index.stats.bytesRead += raw.length; index.stats.manifests++; } catch { continue; }
    const dir = dirOf(mp);
    if (mp.endsWith('package.json')) {
      let json; try { json = JSON.parse(raw); } catch { continue; }
      const entry = packageEntry(json);
      index.manifests.set(dir, { json, entry });
      if (json?.name) index.packages.set(json.name, { name: json.name, dir });
    } else if (mp.endsWith('go.mod')) {
      const m = raw.match(/^module\s+(\S+)/m); if (m) index.goModules.add(m[1], dir);
    }
  }
  // Definitions and resolved import edges.
  for (const f of index.files.values()) {
    if (!f.text) continue;
    for (const d of f.facts.defs) { d.path = f.path; (index.definitions.get(d.name) ?? index.definitions.set(d.name, []).get(d.name)).push(d); }
    for (const im of f.facts.imports) {
      const r = resolveSpecifier(index, f.path, im.specifier, f.lang);
      if (!r) continue;
      const edge = { from: f.path, line: im.line, names: im.named.map((n) => n.alias), imported: im.named.map((n) => n.imported), default: im.default, namespace: im.namespace, reexport: im.reexport, dynamic: im.dynamic };
      const target = r.kind === 'file' ? r.path : r.kind === 'go-package' ? r.dir : null;
      (index.importsOf.get(f.path) ?? index.importsOf.set(f.path, []).get(f.path)).push({ ...edge, target, resolved: r.kind });
      if (r.kind === 'file') (index.importersOf.get(r.path) ?? index.importersOf.set(r.path, []).get(r.path)).push(edge);
      else if (r.kind === 'go-package') { for (const g of index.files.values()) if (g.lang === 'go' && !g.isTest && dirOf(g.path) === r.dir) (index.importersOf.get(g.path) ?? index.importersOf.set(g.path, []).get(g.path)).push({ ...edge, goPackage: true }); }
      else index.unresolved.push({ from: f.path, specifier: im.specifier, line: im.line, kind: r.kind });
    }
  }
  if (anchor) index.anchorPkgRoot = packageRootOf(index, anchor);
  index.stats.elapsedMs = now() - started;
  return index;
}

// Nearest ancestor directory that owns a package.json / go.mod / pyproject (else the root).
export function packageRootOf(index, path) {
  let d = dirOf(path);
  while (true) { if (index.manifests.has(d)) return d; if (!d) return ''; const i = d.lastIndexOf('/'); d = i < 0 ? '' : d.slice(0, i); }
}

export { extname };
