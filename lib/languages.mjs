// Pattern-based language facts for the Workbench selector. Pure, dependency-free and
// deliberately conservative: it reports what the text says (static provenance) and never
// pretends a match is a semantic one. Precise definitions/references come from the LSP
// adapter when a provider is registered (see lsp.mjs).

const TS_EXT = new Set(['.ts', '.tsx', '.mts', '.cts']);
const JS_EXT = new Set(['.js', '.jsx', '.mjs', '.cjs']);
const PY_EXT = new Set(['.py', '.pyi']);
const GO_EXT = new Set(['.go']);

export function extname(path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i) : '';
}

export function languageOf(path) {
  const ext = extname(path);
  if (TS_EXT.has(ext)) return 'ts';
  if (JS_EXT.has(ext)) return 'js';
  if (PY_EXT.has(ext)) return 'python';
  if (GO_EXT.has(ext)) return 'go';
  return null;
}

// A test is the file itself or any parent directory (tests/, __tests__/, spec/).
export function isTestPath(path) {
  const parts = path.split('/');
  const file = parts.pop();
  if (/(^|[._-])(test|spec)\.[cm]?[jt]sx?$/.test(file) || /^test_.*\.py$/.test(file) || /_test\.py$/.test(file) || file.endsWith('_test.go')) return true;
  return parts.some((d) => /^(tests?|__tests__|specs?)$/.test(d));
}

const IDENT = '[A-Za-z_$][A-Za-z0-9_$]*';
const JS_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'class', 'const', 'let', 'var', 'new', 'typeof', 'await', 'async', 'else', 'do', 'try', 'with', 'yield', 'import', 'export', 'default', 'extends', 'in', 'of', 'instanceof', 'delete', 'void', 'throw', 'case']);

const lines = (text) => text.split('\n');
const leading = (s) => s.length - s.trimStart().length;
const stripStrings = (s) => s.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');

function addDef(defs, name, line, kind, exported, ls, col = 0) {
  if (!name || JS_KEYWORDS.has(name)) return;
  defs.push({ name, line, col, kind, exported, endLine: blockEnd(ls, line, kind) });
}

// Estimate where a declaration ends (brace matching, or the indented Python suite).
// 1-based inclusive lines. Bounded so a malformed file cannot loop the scanner.
export function blockEnd(ls, startLine, kind) {
  const first = ls[startLine - 1] ?? '';
  if (kind.startsWith('python')) {
    const indent = leading(first);
    let end = startLine;
    for (let i = startLine; i < ls.length; i++) { const l = ls[i]; if (l.trim() === '') continue; if (leading(l) <= indent) break; end = i + 1; }
    return end;
  }
  const open = first.indexOf('{');
  if (open < 0) return startLine;
  let depth = 0;
  for (let i = startLine - 1; i < ls.length; i++) {
    const l = stripStrings(ls[i]);
    for (let c = i === startLine - 1 ? open : 0; c < l.length; c++) { if (l[c] === '{') depth++; else if (l[c] === '}') { depth--; if (depth === 0) return i + 1; } }
  }
  return Math.min(ls.length, startLine + 40);
}

// Parse an import clause: default import, namespace, named imports with aliases.
function parseClause(clause) {
  const out = { default: null, namespace: null, named: [] };
  let c = clause.trim();
  const ns = c.match(new RegExp('^\\*\\s+as\\s+(' + IDENT + ')'));
  if (ns) { out.namespace = ns[1]; return out; }
  const braced = c.match(/\{([\s\S]*?)\}/);
  if (braced) {
    for (const part of braced[1].split(',')) {
      const m = part.trim().match(new RegExp('^(?:type\\s+)?(' + IDENT + ')(?:\\s+as\\s+(' + IDENT + '))?'));
      if (m) out.named.push({ imported: m[1], alias: m[2] ?? m[1] });
    }
    c = c.replace(braced[0], '').replace(/,\s*$/, '').trim();
  }
  if (c && !c.startsWith('*')) out.default = c.replace(/^type\s+/, '').trim() || null;
  return out;
}

export function analyzeTsJs(text) {
  const defs = [], imports = [];
  const ls = lines(text);
  const reDef = new RegExp('^(export\\s+(?:default\\s+)?)?(declare\\s+)?(async\\s+)?(function\\s*\\*?\\s*(' + IDENT + ')|class\\s+(' + IDENT + ')|(?:const|let|var)\\s+(' + IDENT + ')\\s*(?::[^=]*)?=|(?:interface|type|enum|namespace)\\s+(' + IDENT + '))');
  const reMethod = new RegExp('^\\s+(?:(?:public|private|protected|static|async|readonly|get|set|override|abstract)\\s+)*(?:' + IDENT + '\\s*<[^>]*>\\s*)?\\*?\\s*(' + IDENT + ')\\s*(?:<[^>]*>)?\\([^()]*\\)\\s*(?::\\s*[^{;=]+)?\\s*\\{.*$');
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    const m = l.match(reDef);
    if (m) {
      const name = m[5] || m[6] || m[7] || m[8];
      const kind = m[5] ? 'function' : m[6] ? 'class' : m[7] ? 'variable' : m[8];
      addDef(defs, name, i + 1, kind, !!m[1], ls);
    }
    const im = l.match(/^\s*(import|export)\s+([^'"]*?)\s*from\s*['"]([^'"]+)['"]/);
    if (im) {
      const clause = im[2].trim();
      const star = clause.match(/^\*(?:\s+as\s+(\w+))?$/);
      const parsed = star ? { default: null, namespace: star[1] ?? null, named: [] } : parseClause(clause);
      imports.push({ specifier: im[3], ...parsed, reexport: im[1] === 'export', line: i + 1, dynamic: false });
      continue;
    }
    // A line may both declare a variable and import dynamically (const m = await import('x')).
    const side = l.match(/^\s*import\s*['"]([^'"]+)['"]/);
    if (side) imports.push({ specifier: side[1], named: [], default: null, namespace: null, reexport: false, line: i + 1, dynamic: true });
    for (const d of l.matchAll(/\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) imports.push({ specifier: d[1], named: [], default: null, namespace: null, reexport: false, line: i + 1, dynamic: true });
    if (side || /\b(?:require|import)\s*\(/.test(l)) continue;
    const mm = m ? null : l.match(reMethod);
    if (mm) addDef(defs, mm[1], i + 1, 'method', false, ls, l.indexOf(mm[1]));
  }
  return { defs, imports };
}

// `path` marks a package's __init__ module: an imported name there is the package's public
// surface (a Python barrel), so the selector may follow its importers like a JS re-export.
export function analyzePython(text, path = '') {
  const defs = [], imports = [];
  const ls = lines(text);
  const reexport = /(?:^|\/)__init__\.py$/.test(path);
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    let m = l.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
    if (m) { addDef(defs, m[1], i + 1, 'python-def', !m[1].startsWith('_'), ls); continue; }
    m = l.match(/^class\s+([A-Za-z_]\w*)/);
    if (m) { addDef(defs, m[1], i + 1, 'python-class', !m[1].startsWith('_'), ls); continue; }
    m = l.match(/^([A-Z_][A-Z0-9_]*)\s*(?::[^=]+)?=\s*/);
    if (m) { addDef(defs, m[1], i + 1, 'python-const', true, ls); continue; }
    m = l.match(/^from\s+([\w.]+)\s+import\s+(?:\(([^)]*)|(.+))$/);
    if (m) { const named = []; for (const n of (m[2] ?? m[3] ?? '').split(',')) { const mm = n.trim().match(/^(\w+)(?:\s+as\s+(\w+))?/); if (mm) named.push({ imported: mm[1], alias: mm[2] ?? mm[1] }); } imports.push({ specifier: m[1], named, default: null, namespace: null, reexport, line: i + 1, dynamic: false }); continue; }
    m = l.match(/^import\s+([\w.]+)(?:\s+as\s+(\w+))?/);
    if (m) imports.push({ specifier: m[1], named: [], default: null, namespace: m[2] ?? null, reexport: false, line: i + 1, dynamic: false });
  }
  return { defs, imports };
}

export function analyzeGo(text) {
  const defs = [], imports = [];
  const ls = lines(text);
  const block = text.match(/import\s*\(([\s\S]*?)\)/);
  // A block import's lines carry their real 1-based line numbers; a 0 would make an empty
  // excerpt range later and the evidence row would be dropped without a reason.
  const blockLine = block ? text.slice(0, block.index).split('\n').length : 0;
  const importLines = block ? block[1].split('\n').map((l, i) => ({ l, line: blockLine + i })) : [];
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    let m = l.match(/^func\s+(?:\(\s*\w*\s*\*?([\w.]+)\s*\)\s*)?([A-Za-z_]\w*)\s*\(/);
    if (m) { addDef(defs, m[2], i + 1, m[1] ? 'method' : 'go-func', /^[A-Z]/.test(m[2]), ls); continue; }
    m = l.match(/^type\s+([A-Za-z_]\w*)\s/);
    if (m) { addDef(defs, m[1], i + 1, 'go-type', /^[A-Z]/.test(m[1]), ls); continue; }
    m = l.match(/^(?:const|var)\s+([A-Za-z_]\w*)\b/);
    if (m) { addDef(defs, m[1], i + 1, 'go-var', /^[A-Z]/.test(m[1]), ls); continue; }
    m = l.match(/^import\s+(?:(\w+)\s+)?"([^"]+)"$/);
    if (m) importLines.push({ l, line: i + 1 });
  }
  for (const { l, line } of importLines) { const body = l.replace(/^\s*import\s+/, ''); const m = body.match(/^\s*(?:(\w+|\.)\s+)?"([^"]+)"/); if (m && m[1] !== '_') imports.push({ specifier: m[2], named: [], default: null, namespace: m[1] ?? null, reexport: false, line, dynamic: false }); }
  return { defs, imports };
}

export function analyze(path, text) {
  const lang = languageOf(path);
  if (lang === 'ts' || lang === 'js') return analyzeTsJs(text);
  if (lang === 'python') return analyzePython(text, path);
  if (lang === 'go') return analyzeGo(text);
  return { defs: [], imports: [] };
}

// Whole-word identifier occurrences. `commentOnly` marks a line whose only match sits inside a
// comment, so the selector can down-rank it instead of counting it as code; `inString` marks a
// line whose only match sits inside a string literal, so a caller line can be cited ahead of a
// test title or a log message that merely spells the name.
export function references(text, names) {
  const set = [...new Set(names)].filter(Boolean);
  if (!set.length) return [];
  const re = new RegExp('(?<![A-Za-z0-9_$])(' + set.map(escapeRe).join('|') + ')(?![A-Za-z0-9_$])');
  const literal = /(["'\x60])(?:\\[\s\S]|(?!\1)[^\\])*\1/g;
  const out = [];
  const ls = lines(text);
  for (let i = 0; i < ls.length; i++) {
    const code = ls[i].replace(/\/\/.*$|\/\*.*?\*\//g, '');
    const m = code.match(re) || ls[i].match(re);
    if (!m) continue;
    const inCode = !!code.match(re);
    out.push({ line: i + 1, name: m[1], commentOnly: !inCode, inString: inCode && !code.replace(literal, '""').match(re) });
  }
  return out;
}

export function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
