// The Workbench context selector. Pure: consumes an index (see indexer.mjs) and a query,
// returns canonical JSON. The invariant that separates it from the legacy selectors:
// evidence is RANKED FIRST and the file/byte budgets are spent AFTERWARDS, so a
// late-traversed definition can never be displaced by an early-traversed distractor.

import { references } from './languages.mjs';
import { packageRootOf } from './indexer.mjs';

export const DEFAULT_QUERY_LIMITS = Object.freeze({
  maxFiles: 8,            // evidence files in the output
  maxBytes: 6000,         // UTF-8 bytes of excerpt text (not model tokens)
  maxExcerptLines: 40,    // lines per definition excerpt
  contextLines: 2,        // lines of context around a reference
  maxCandidates: 400,     // edges examined per query
  maxBarrelDepth: 3,      // re-export chains followed
  includeMentions: false, // same-name uses without an import edge
});

export const SCORE = Object.freeze({ lspDefinition: 1100, definition: 1000, lspReference: 820, test: 760, caller: 700, moduleTest: 640, importer: 500, mention: 100 });
const KIND_WEIGHT = { class: 6, interface: 5, type: 5, function: 5, 'python-def': 5, 'python-class': 6, 'go-func': 5, 'go-type': 6, enum: 5, method: 4, 'python-const': 2, variable: 1, 'go-var': 1 };
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
// Directory of a workspace-relative path; '' for a file at the workspace root (a slice on
// lastIndexOf('/') would chop the last character off a root-level file name).
const dirOf = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
const bytesOf = (s) => Buffer.byteLength(s, 'utf8');
const fileLines = (file) => file.text.split('\n');

function wordAt(file, line, character) {
  const text = fileLines(file)[line - 1] ?? '';
  const col = Math.max(0, (character ?? 1) - 1);
  for (const m of text.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)) { if (col >= m.index && col < m.index + m[0].length) return m[0]; }
  return text.slice(col).match(/^[A-Za-z_$][A-Za-z0-9_$]*/)?.[0] ?? null;
}

// Follow the anchor's own imports (through re-export barrels) to the file that declares
// the symbol. This is the signal that separates a same-name declaration in another package.
function reachableDefinition(index, anchorPath, symbol, depth = 0, seen = new Set()) {
  if (!anchorPath || depth > 4 || seen.has(anchorPath)) return null;
  seen.add(anchorPath);
  for (const e of index.importsOf.get(anchorPath) ?? []) {
    const names = [...(e.imported ?? []), ...(e.namespace ? [symbol] : [])];
    if (!e.reexport && !e.dynamic && !names.includes(symbol)) continue;
    const def = (index.definitions.get(symbol) ?? []).find((d) => d.path === e.target);
    if (def) return def;
    const next = reachableDefinition(index, e.target, symbol, depth + 1, seen);
    if (next) return next;
  }
  return null;
}

function pickPrimary(index, cands, anchorPath) {
  if (!cands.length) return null;
  const anchorRoot = anchorPath ? packageRootOf(index, anchorPath) : null;
  const reached = anchorPath ? reachableDefinition(index, anchorPath, cands[0].name) : null;
  const nonTestImporters = (d) => Math.min(5, (index.importersOf.get(d.path) ?? []).filter((e) => !index.files.get(e.from)?.isTest).length);
  const scoreOf = (d) => (reached && reached.path === d.path && reached.line === d.line ? 200 : 0) + (d.path === anchorPath ? 100 : 0)
    + (anchorRoot !== null && packageRootOf(index, d.path) === anchorRoot ? 20 : 0) + 3 * nonTestImporters(d) + (d.exported ? 10 : 0) + (KIND_WEIGHT[d.kind] ?? 0);
  return [...cands].sort((a, b) => scoreOf(b) - scoreOf(a) || a.path.localeCompare(b.path, 'en') || a.line - b.line)[0];
}

function excerptLines(file, ranges, maxLines) {
  const ls = fileLines(file);
  const merged = [];
  for (const r of [...ranges].sort((a, b) => a.startLine - b.startLine)) {
    const last = merged[merged.length - 1];
    if (last && r.startLine <= last.endLine + 1) last.endLine = Math.max(last.endLine, r.endLine);
    else merged.push({ startLine: r.startLine, endLine: Math.min(r.endLine, ls.length) });
  }
  const out = [];
  let budget = maxLines;
  for (const r of merged) {
    if (budget <= 0) break;
    const startLine = Math.max(1, r.startLine), endLine = Math.min(r.endLine, startLine - 1 + budget, ls.length);
    if (endLine < startLine) continue;
    out.push({ startLine, endLine, text: ls.slice(startLine - 1, endLine).join('\n') });
    budget -= endLine - startLine + 1;
  }
  return out;
}

function testCommands(index, files) {
  const byRoot = new Map();
  for (const f of files) { const r = packageRootOf(index, f.path); (byRoot.get(r) ?? byRoot.set(r, []).get(r)).push(f); }
  const cmds = [];
  for (const [root, fs] of byRoot) {
    const lang = fs[0].lang;
    const rel = fs.map((f) => (root ? f.path.slice(root.length + 1) : f.path)).join(' ');
    // Commands run from the workspace root; only `npm test -w` executes inside the package.
    const fromRoot = fs.map((f) => f.path).join(' ');
    const pkg = index.manifests.get(root)?.json;
    if (lang === 'go') cmds.push({ cmd: 'go test ./' + (root ? root + '/...' : '...'), reason: 'Go tests for the affected package' });
    else if (lang === 'python') cmds.push({ cmd: 'python -m pytest ' + fromRoot, reason: 'Python tests that reference the symbol' });
    else if (pkg?.scripts?.test && !/^node --test/.test(pkg.scripts.test)) cmds.push({ cmd: 'npm test' + (pkg.name ? ' -w ' + pkg.name : '') + ' -- ' + rel, reason: 'package test script, scoped to the affected test files' });
    else cmds.push({ cmd: 'node --test ' + fromRoot, reason: 'node:test files that reference the symbol' });
  }
  return cmds;
}

export function selectContext(index, query = {}, opts = {}) {
  const Q = { ...DEFAULT_QUERY_LIMITS, ...(opts.limits || {}), ...(query.limits || {}) };
  const fail = (code, message) => ({ ok: false, error: { code, message } });
  const anchor = query.anchor ? query.anchor.replaceAll('\\', '/').replace(/^\.\//, '') : null;
  if (!Number.isInteger(Q.maxFiles) || !Number.isInteger(Q.maxBytes) || Q.maxFiles < 0 || Q.maxBytes < 0) return fail('INVALID_LIMITS', 'limits.maxFiles and limits.maxBytes must be non-negative integers');
  if (!anchor && !query.symbol) return fail('INVALID_ARGS', 'anchor or symbol is required');
  if (anchor && (anchor.startsWith('..') || anchor.startsWith('/') || /^[A-Za-z]:/.test(anchor))) return fail('INVALID_ARGS', 'anchor must be workspace-relative');
  const anchorFile = anchor ? index.files.get(anchor) : null;
  if (anchor && !anchorFile) return fail('ANCHOR_NOT_FOUND', 'anchor is not an indexed source file: ' + anchor);
  if (anchorFile && !anchorFile.text) return fail('ANCHOR_UNREAD', 'anchor could not be read within the index limits (' + anchorFile.unread + '): ' + anchor);

  let symbol = query.symbol?.trim() || null, symbolSource = 'explicit';
  if (!symbol && anchorFile && Number.isInteger(query.line)) { symbol = wordAt(anchorFile, query.line, query.character); symbolSource = 'position'; }
  if (!symbol && anchorFile) {
    const primaries = anchorFile.facts.defs.filter((d) => d.exported && (KIND_WEIGHT[d.kind] ?? 0) >= 4);
    symbol = (primaries[0] ?? anchorFile.facts.defs[0])?.name ?? null; symbolSource = 'anchor-primary';
  }
  if (!symbol || !IDENT_RE.test(symbol)) return fail('SYMBOL_NOT_FOUND', 'no symbol given and none found at the anchor' + (query.line ? ' position' : ''));

  const sem = opts.semantic?.[symbol] ?? null;
  const cands = index.definitions.get(symbol) ?? [];
  let primary = null;
  const shadowed = [];
  if (sem?.definition && index.files.has(sem.definition.path)) {
    primary = { ...sem.definition, name: symbol, kind: 'unknown', exported: true, provenance: 'lsp' };
    for (const c of cands) if (c.path !== primary.path || c.line !== primary.line) shadowed.push({ path: c.path, line: c.line, kind: c.kind, reason: 'same name elsewhere; the language server resolved the anchor to ' + primary.path + ':' + primary.line });
  } else {
    primary = pickPrimary(index, cands, anchor);
    for (const c of cands) if (c !== primary) shadowed.push({ path: c.path, line: c.line, kind: c.kind, exported: c.exported, reason: c.kind === 'method' ? 'method with the same name on another class' : 'declaration with the same name in another file' });
  }

  const items = [];
  const omitted = { fileLimit: 0, byteLimit: 0, mentions: 0, commentOnly: 0, barrelNoUse: 0, candidateLimit: 0, shadowed: shadowed.length, emptyExcerpt: 0 };
  const warnings = [];
  const considered = { edges: 0, filesWithMentions: 0 };
  const isPrimaryDef = (path, line) => path === primary?.path && line === primary?.line;
  if (primary) {
    const lsp = primary.provenance === 'lsp';
    items.push({ kind: 'definition', path: primary.path, ranges: [{ startLine: primary.line, endLine: primary.endLine ?? primary.line }], score: lsp ? SCORE.lspDefinition : SCORE.definition, provenance: lsp ? 'lsp' : 'static', reason: (primary.kind === 'unknown' ? 'definition' : primary.kind) + ' ' + symbol + (primary.exported ? ' (exported)' : '') });
  }
  for (const r of sem?.references ?? []) {
    if (isPrimaryDef(r.path, r.line)) continue;
    const f = index.files.get(r.path); if (!f?.text) continue;
    items.push({ kind: f.isTest ? 'test' : 'caller', path: r.path, ranges: [{ startLine: r.line, endLine: r.line }], score: f.isTest ? SCORE.test : SCORE.lspReference, provenance: 'lsp', reason: 'language server reference' });
  }

  const aliasOf = (edge) => { const i = edge.imported?.indexOf(symbol) ?? -1; return i >= 0 ? edge.names[i] : null; };
  const addEdge = (edge, depth, via) => {
    considered.edges++;
    const f = index.files.get(edge.from);
    if (!f?.text) return;
    // A re-export barrel is not a use: record it as an importer and follow its own importers.
    if (edge.reexport) {
      if (!items.some((it) => it.kind === 'importer' && it.path === f.path)) items.push({ kind: 'importer', path: f.path, ranges: [{ startLine: edge.line, endLine: edge.line }], score: SCORE.importer - depth * 5, provenance: 'static', reason: 're-exports ' + symbol + (edge.namespace ? ' via * as ' + edge.namespace : '') + ' from ' + (via ?? primary.path) });
      if (depth < Q.maxBarrelDepth) for (const up of index.importersOf.get(f.path) ?? []) addEdge(up, depth + 1, f.path);
      return;
    }
    const alias = edge.namespace ?? aliasOf(edge) ?? edge.default ?? null;
    const names = [symbol, ...(alias && alias !== symbol ? [alias] : [])];
    const refs = references(f.text, names).filter((r) => !isPrimaryDef(f.path, r.line));
    // The import statement that binds the name is not a use: a file that imports the symbol and
    // never mentions it again is not a caller. Cite the first real use site (code before string
    // literals) in the reason so it points at the call, not at a test title.
    // Every import/export-from line of the file is a binding, not a use: with two imports of
    // the symbol, attributing a use to the first edge must not count the second import line.
    const bindingLines = new Set((index.importsOf.get(f.path) ?? []).map((e) => e.line));
    bindingLines.add(edge.line);
    const uses = refs.filter((r) => !r.commentOnly && !r.inString && !bindingLines.has(r.line));
    const importedName = edge.namespace ? edge.namespace + '.' + symbol : alias && alias !== symbol ? symbol + ' as ' + alias : symbol;
    if (uses.length) {
      const isTest = f.isTest;
      items.push({ kind: isTest ? 'test' : 'caller', path: f.path, alias: alias && alias !== symbol ? alias : null, via: via || null, ranges: uses.map((u) => ({ startLine: Math.max(1, u.line - Q.contextLines), endLine: u.line + Q.contextLines })), score: (isTest ? SCORE.test : SCORE.caller) - depth * 5, provenance: 'static', reason: (isTest ? 'test imports ' : 'imports ') + importedName + ' from ' + (via ?? primary.path) + ' and uses it at line ' + (uses.find((u) => !u.inString) ?? uses[0]).line });
      return;
    }
    if (refs.length) { omitted.commentOnly++; return; }
    // "test file imports the defining module" is only true for an edge that names the symbol's
    // module. A Go package import attaches to every file of the package without naming anything,
    // so it must not turn each package test into evidence for this symbol.
    if (f.isTest && depth === 0 && (edge.namespace || aliasOf(edge))) { items.push({ kind: 'test', path: f.path, ranges: [{ startLine: edge.line, endLine: edge.line }], score: SCORE.moduleTest, provenance: 'static', reason: 'test file imports the defining module' }); return; }
    omitted.barrelNoUse++;
  };
  if (primary) {
    const edges = index.importersOf.get(primary.path) ?? [];
    if (edges.length > Q.maxCandidates) { omitted.candidateLimit += edges.length - Q.maxCandidates; warnings.push('CANDIDATE_LIMIT: examined ' + Q.maxCandidates + ' of ' + edges.length + ' direct importers'); }
    for (const e of edges.slice(0, Q.maxCandidates)) addEdge(e, 0, null);
  }
  // Same-package tests (Go _test.go, pytest in the same package) have no import edge: find
  // them by reference in the owner's directory and its tests/ subdirectory.
  if (primary) {
    const ownerDir = dirOf(primary.path);
    for (const f of index.files.values()) {
      if (!f.isTest || !f.text || f.path === primary.path || items.some((it) => it.path === f.path)) continue;
      const dir = dirOf(f.path);
      if (dir !== ownerDir && dir !== ownerDir + '/tests') continue;
      const uses = references(f.text, [symbol]).filter((r) => !r.commentOnly && !r.inString);
      if (uses.length) items.push({ kind: 'test', path: f.path, ranges: uses.slice(0, 2).map((u) => ({ startLine: Math.max(1, u.line - Q.contextLines), endLine: u.line + Q.contextLines })), score: SCORE.moduleTest, provenance: 'static', reason: 'same-package test references ' + symbol + ' at line ' + uses[0].line });
    }
  }
  // Same-package Go callers have no import edge either: a Go package is a directory, and a
  // call inside it names the symbol directly. Find them by reference in the definition's own
  // directory, non-test files only (the test scan above covers _test.go).
  if (primary && index.files.get(primary.path)?.lang === 'go') {
    const ownerDir = dirOf(primary.path);
    for (const f of index.files.values()) {
      if (f.lang !== 'go' || f.isTest || !f.text || f.path === primary.path || items.some((it) => it.path === f.path)) continue;
      const dir = dirOf(f.path);
      if (dir !== ownerDir) continue;
      const uses = references(f.text, [symbol]).filter((r) => !r.commentOnly && !r.inString);
      if (uses.length) items.push({ kind: 'caller', path: f.path, ranges: uses.slice(0, 2).map((u) => ({ startLine: Math.max(1, u.line - Q.contextLines), endLine: u.line + Q.contextLines })), score: SCORE.caller - 5, provenance: 'static', reason: 'same-package call at line ' + uses[0].line });
    }
  }
  if (Q.includeMentions && primary) {
    for (const f of index.files.values()) {
      if (!f.text || f.path === primary.path || items.some((it) => it.path === f.path)) continue;
      const refs = references(f.text, [symbol]);
      if (!refs.length) continue;
      considered.filesWithMentions++;
      if (refs.some((r) => !r.commentOnly)) items.push({ kind: 'mention', path: f.path, ranges: refs.slice(0, 3).map((r) => ({ startLine: r.line, endLine: r.line })), score: SCORE.mention, provenance: 'static', reason: 'uses the name without an import edge' });
      else omitted.commentOnly++;
    }
  }

  // Rank first: score, then path, then first line. Deterministic for a fixed index.
  items.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path, 'en') || a.ranges[0].startLine - b.ranges[0].startLine);
  const evidence = [];

  // The same import edge can be reached by several routes. Keep the highest ranked
  // occurrence of each finding. Distinct LSP lines share a path and reason.
  const seenRows = new Set();
  let kept = 0;
  for (const it of items) {
    const key = JSON.stringify([it.kind, it.path, it.provenance, it.reason, it.ranges, it.alias, it.via]);
    if (seenRows.has(key)) continue;
    seenRows.add(key);
    items[kept++] = it;
  }
  items.length = kept;

  const usage = { files: 0, bytes: 0 };
  const seenFiles = new Set();
  for (const it of items) {
    const f = index.files.get(it.path);
    if (!f?.text) continue;
    if (!seenFiles.has(it.path) && seenFiles.size >= Q.maxFiles) { omitted.fileLimit++; continue; }
    const ranges = it.ranges.map((r) => it.kind === 'definition' ? { startLine: r.startLine, endLine: Math.min(r.endLine, r.startLine + Q.maxExcerptLines - 1) } : r);
    const ex = excerptLines(f, ranges, it.kind === 'definition' ? Q.maxExcerptLines : Q.contextLines * 2 + 1);
    // A ranked item that cannot produce an excerpt is still a drop: count it, so partial always
    // carries a reason (observed: Go import edges with line 0 produced empty ranges).
    if (!ex.length) { omitted.emptyExcerpt++; continue; }
    const cost = bytesOf(it.path) + bytesOf(ex.map((e) => e.text).join('\n')) + 2;
    if (usage.bytes + cost > Q.maxBytes) { omitted.byteLimit++; continue; }
    usage.bytes += cost;
    seenFiles.add(it.path);
    evidence.push({ kind: it.kind, path: it.path, score: it.score, provenance: it.provenance, reason: it.reason, ...(it.alias ? { alias: it.alias } : {}), ...(it.via ? { via: it.via } : {}), ranges: ex, bytes: cost });
  }
  usage.files = seenFiles.size;
  if (Q.maxFiles === 0) warnings.push('ZERO_FILE_LIMIT: no evidence files returned by request');
  if (Q.maxBytes === 0) warnings.push('ZERO_BYTE_LIMIT: no excerpts returned by request');
  const tests = evidence.filter((e) => e.kind === 'test').map((e) => e.path);
  const plan = [];
  for (const t of testCommands(index, tests.map((p) => index.files.get(p)))) plan.push({ step: 'test', cmd: t.cmd, reason: t.reason, status: 'planned' });
  const ownerRoot = primary ? packageRootOf(index, primary.path) : null;
  if (primary && ['ts', 'js'].includes(index.files.get(primary.path)?.lang) && (index.manifests.get(ownerRoot)?.json?.devDependencies?.typescript || index.manifests.get('')?.json?.devDependencies?.typescript)) plan.push({ step: 'typecheck', cmd: 'npx tsc --noEmit' + (ownerRoot ? ' -p ' + ownerRoot : ''), reason: 'TypeScript consumers of a changed signature', status: 'planned' });
  const aliases = [...new Set(evidence.map((e) => e.alias).filter(Boolean))];
  if (aliases.length) {
    // Suggest a search that matches the languages actually in the bundle, not a fixed JS list.
    const exts = [...new Set(evidence.map((e) => (e.path.match(/\.[A-Za-z0-9]+$/) ?? [''])[0]).filter((x) => x && x !== '.json'))];
    const includeFlags = (exts.length ? exts : ['.ts', '.tsx', '.js']).map((x) => '--include=*' + x).join(' ');
    plan.push({ step: 'search', cmd: 'grep -rnE "' + aliases.join('|') + '" ' + includeFlags + ' .', reason: 'the symbol is imported under an alias; callers may use only the alias', status: 'planned' });
  }
  plan.push({ step: 'verify', cmd: null, reason: 'verify is a plan until an authorized runner executes the checks', status: 'planned' });

  const partial = evidence.length < items.length || !!index.stats.stopped;
  const count = (k) => evidence.filter((e) => e.kind === k).length;
  const partialReasons = [];
  if (omitted.fileLimit) partialReasons.push('file-limit:' + omitted.fileLimit);
  if (omitted.byteLimit) partialReasons.push('byte-limit:' + omitted.byteLimit);
  if (omitted.candidateLimit) partialReasons.push('candidate-limit:' + omitted.candidateLimit);
  if (omitted.emptyExcerpt) partialReasons.push('empty-excerpt:' + omitted.emptyExcerpt);
  if (index.stats.stopped) partialReasons.push('index-stopped:' + index.stats.stopped);
  return {
    ok: true,
    symbol, symbolSource, anchor, intent: query.intent ?? 'change',
    definition: primary ? { path: primary.path, startLine: primary.line, endLine: primary.endLine ?? primary.line, kind: primary.kind, exported: primary.exported ?? null, provenance: primary.provenance ?? 'static', confidence: primary.provenance === 'lsp' ? 'verified' : cands.length > 1 ? 'ambiguous' : 'static' } : null,
    counts: { definition: count('definition'), callers: count('caller'), tests: count('test'), importers: count('importer'), mentions: count('mention') },
    evidence, tests, shadowed, plan, aliases,
    limits: { maxFiles: Q.maxFiles, maxBytes: Q.maxBytes, maxExcerptLines: Q.maxExcerptLines, contextLines: Q.contextLines, maxCandidates: Q.maxCandidates },
    usage: { ...usage, estimatedTokensApprox: Math.ceil(usage.bytes / 4) },
    omitted, warnings, partial, partialReasons,
    stats: { ...index.stats, files: index.files.size, edgesConsidered: considered.edges, filesWithMentions: considered.filesWithMentions, itemsRanked: items.length },
  };
}
