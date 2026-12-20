#!/usr/bin/env node
// scripts/demo.mjs - the first-run proof: one symbol, one small tree, the real selector,
// and a before/after reroute that changes the answer.
//
// Standalone: plain Node (>= 22), no dependencies, no model key, no network, and no writes
// to the repository. The plugin itself runs on the host's guarded FileSystem service
// (lib/host-fs.mjs); this script wires a tiny read-only adapter over the example directory
// so the same selection logic the plugin ships can be tried without installing DSH. The
// adapter never resolves a path outside the root it was given.
//
// Usage (from any working directory; paths are resolved from this file's location):
//   node scripts/demo.mjs                          check examples/checkout and self-check
//   node scripts/demo.mjs --json                   the same result as JSON
//   node scripts/demo.mjs --compare                reroute one import, rerun, check behavior
//   node scripts/demo.mjs --example subscriptions  the Python example (same two modes)
//   node scripts/demo.mjs --root <dir>             run against a COPY of the example directory
//
// --root exists for copies: the shipped examples are addressed by --example, so a copy that
// was edited on purpose is the only thing --root is for.
//
// --compare never edits the repository. The reroute is applied in an in-memory overlay for
// the selection and to a disposable copy under the OS temp directory for the behavior check.
//
// Exit codes: 0 assertions pass, 1 an assertion failed, 2 the demo could not run.

import { readdir, readFile, lstat, cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { buildIndex, isInside } from '../lib/indexer.mjs';
import { selectContext } from '../lib/selector.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

export const EXAMPLE_ROOT = resolve(REPO, 'examples', 'checkout');
export const PY_EXAMPLE_ROOT = resolve(REPO, 'examples', 'subscriptions');
export const DEMO_QUERY = Object.freeze({
  anchor: 'app/checkout.js',
  symbol: 'canOrder',
  intent: 'change',
  limits: Object.freeze({ maxFiles: 4, maxBytes: 4000, includeMentions: false }),
});
export const PY_DEMO_QUERY = Object.freeze({
  anchor: 'app/access.py',
  symbol: 'can_access',
  intent: 'change',
  limits: Object.freeze({ maxFiles: 4, maxBytes: 4000, includeMentions: false }),
});
// The example's own test command. The selector did not identify it: these tests exercise
// checkout(), not canOrder(), so the command is advice, not a finding.
export const MANUAL_TEST_COMMAND = 'node --test examples/checkout/test/checkout.test.js';
export const PY_MANUAL_TEST_COMMAND = 'python -m tests.test_access   # from examples/subscriptions';

// The one-line edit that reroutes the symbol to its archived twin. Same file, same export
// name, same caller - only the module the re-export points at changes.
export const CHECKOUT_REROUTE = Object.freeze({
  file: 'shop/index.js',
  find: 'export { canOrder } from "./policy.js"',
  replace: 'export { canOrder } from "../archive/policy.js"',
  shown: 'export { canOrder } from "./policy.js"  ->  export { canOrder } from "../archive/policy.js"',
});
export const PY_REROUTE = Object.freeze({
  file: 'subscriptions/__init__.py',
  find: 'from .policy import can_access',
  replace: 'from .legacy import can_access',
  shown: 'from .policy import can_access  ->  from .legacy import can_access',
});

// Read-only adapter limited to one root. A path that resolves outside the root is refused
// before anything is read, and symlinks are reported as such so the indexer can skip them.
// `overlay` maps a workspace-relative path to replacement text: it exists so --compare can
// answer "what would the selector say if this one line changed?" without touching disk.
export function makeExampleFs(root = EXAMPLE_ROOT, overlay = null) {
  const base = resolve(root);
  const abs = (rel) => {
    const p = resolve(base, rel);
    if (p !== base && !p.startsWith(base + sep)) {
      throw Object.assign(new Error('refused: path leaves the example root: ' + rel), { code: 'DEMO_PATH_ESCAPE' });
    }
    return p;
  };
  return {
    root: base,
    async listDir(rel) {
      const out = [];
      for (const entry of await readdir(abs(rel), { withFileTypes: true })) {
        const st = await lstat(join(abs(rel), entry.name));
        out.push({
          name: entry.name,
          type: entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other',
          symlink: st.isSymbolicLink(),
          size: st.size,
        });
      }
      return out;
    },
    async readFileBytes(rel, maxBytes) {
      const key = String(rel).replaceAll('\\', '/');
      const buf = overlay && Object.prototype.hasOwnProperty.call(overlay, key)
        ? Buffer.from(overlay[key], 'utf8')
        : await readFile(abs(rel));
      return Number.isInteger(maxBytes) && maxBytes >= 0 ? buf.subarray(0, maxBytes) : buf;
    },
  };
}

// The production pipeline: index the bounded tree, then rank candidates and spend the
// file/byte budget afterwards (lib/indexer.mjs + lib/selector.mjs).
export async function runDemo({ root = EXAMPLE_ROOT, overlay = null } = {}) {
  const index = await buildIndex(makeExampleFs(root, overlay), '', {}, { anchor: DEMO_QUERY.anchor });
  return selectContext(index, { ...DEMO_QUERY });
}

export async function runPythonDemo({ root = PY_EXAMPLE_ROOT, overlay = null } = {}) {
  const index = await buildIndex(makeExampleFs(root, overlay), '', {}, { anchor: PY_DEMO_QUERY.anchor });
  return selectContext(index, { ...PY_DEMO_QUERY });
}

// Independent expected-result check. The expectations are written here from the example's
// source, not read back from the selector's scores.
export function verifyDemo(result) {
  const failures = [];
  const expect = (cond, message) => { if (!cond) failures.push(message); };
  expect(result.ok === true, 'selector returned an error result: ' + (result.error && result.error.code ? result.error.code : 'UNKNOWN'));
  const def = result.definition;
  expect(!!def && def.path === 'shop/policy.js' && def.startLine === 1, 'primary definition must be shop/policy.js:1 (got ' + (def ? def.path + ':' + def.startLine : 'none') + ')');
  expect(!result.evidence.some((e) => e.path === 'archive/policy.js'), 'the decoy archive/policy.js must never be returned as evidence');
  expect(result.shadowed.some((s) => s.path === 'archive/policy.js'), 'the decoy archive/policy.js must be disclosed under shadowed');
  expect(!result.evidence.some((e) => e.path === 'notes/history.js'), 'a comment must not count as a caller');
  expect(result.counts.mentions === 0, 'a comment must not be counted as a mention');
  const caller = result.evidence.find((e) => e.kind === 'caller');
  expect(!!caller && caller.path === 'app/checkout.js' && caller.alias === 'permitted', 'the aliased caller app/checkout.js must be found with alias permitted');
  expect(!!caller && /uses it at line 4$/.test(caller.reason), 'the caller reason must cite the call line (4), not the import line: ' + (caller ? caller.reason : ''));
  expect(result.tests.includes('shop/policy.test.js'), 'the unit test that imports canOrder directly must be found');
  expect(result.usage.files <= DEMO_QUERY.limits.maxFiles, 'file cap exceeded: ' + result.usage.files + ' > ' + DEMO_QUERY.limits.maxFiles);
  expect(result.usage.bytes <= DEMO_QUERY.limits.maxBytes, 'byte cap exceeded: ' + result.usage.bytes + ' > ' + DEMO_QUERY.limits.maxBytes);
  expect(result.evidence.every((e) => isInside('', e.path)), 'evidence paths must stay inside the example root');
  expect(!!def && isInside('', def.path), 'the definition path must stay inside the example root');
  return failures;
}

export function verifyPythonDemo(result) {
  const failures = [];
  const expect = (cond, message) => { if (!cond) failures.push(message); };
  expect(result.ok === true, 'selector returned an error result: ' + (result.error && result.error.code ? result.error.code : 'UNKNOWN'));
  const def = result.definition;
  expect(!!def && def.path === 'subscriptions/policy.py' && def.startLine === 1, 'primary definition must be subscriptions/policy.py:1 (got ' + (def ? def.path + ':' + def.startLine : 'none') + ')');
  expect(!result.evidence.some((e) => e.path.startsWith('archive/')), 'no archived rule may be returned as evidence');
  expect(result.shadowed.some((s) => s.path === 'archive/policy.py') && result.shadowed.some((s) => s.path === 'subscriptions/legacy.py'), 'both rules the anchor does not reach (archive/policy.py and subscriptions/legacy.py) must be disclosed under shadowed');
  expect(!result.evidence.some((e) => e.path === 'notes/history.py'), 'a comment must not count as a caller');
  expect(result.counts.mentions === 0, 'a comment must not be counted as a mention');
  const caller = result.evidence.find((e) => e.kind === 'caller');
  expect(!!caller && caller.path === 'app/access.py' && caller.alias === 'permitted', 'the aliased caller app/access.py must be found with alias permitted');
  expect(!!caller && /uses it at line 5$/.test(caller.reason), 'the caller reason must cite the call line (5), not the import line: ' + (caller ? caller.reason : ''));
  expect(result.tests.includes('subscriptions/test_policy.py'), 'the unit test that imports can_access from its package must be found');
  expect(result.evidence.some((e) => e.kind === 'importer' && e.path === 'subscriptions/__init__.py'), 'the package __init__ re-export must be reported as an importer, not a caller');
  expect(result.usage.files <= PY_DEMO_QUERY.limits.maxFiles, 'file cap exceeded: ' + result.usage.files + ' > ' + PY_DEMO_QUERY.limits.maxFiles);
  expect(result.usage.bytes <= PY_DEMO_QUERY.limits.maxBytes, 'byte cap exceeded: ' + result.usage.bytes + ' > ' + PY_DEMO_QUERY.limits.maxBytes);
  expect(result.evidence.every((e) => isInside('', e.path)), 'evidence paths must stay inside the example root');
  expect(!!def && isInside('', def.path), 'the definition path must stay inside the example root');
  return failures;
}

const locate = (e) => e.path + ':' + e.ranges[0].startLine + (e.ranges[0].endLine > e.ranges[0].startLine ? '-' + e.ranges[0].endLine : '');

// The transcript is pasted into a README and read in a normal terminal, so no line may pass
// TRANSCRIPT_WIDTH columns. A row is a label plus segments (location, reason, score): segments
// are packed greedily, a segment that does not fit starts a continuation line aligned under the
// first one, and a segment longer than the remaining room is wrapped at word boundaries.
export const TRANSCRIPT_WIDTH = 96;
export const CONT = '    ';
export function row(label, segments, width = TRANSCRIPT_WIDTH) {
  const out = [];
  let cur = '';
  let first = true;
  const prefix = () => (first ? label : CONT);
  const room = () => width - prefix().length;
  const flush = () => { if (cur.length) { out.push(prefix() + cur); first = false; cur = ''; } };
  const wrapWords = (text, r) => {
    const parts = [];
    let line = '';
    for (const w of String(text).split(' ')) {
      if (!line.length) line = w;
      else if (line.length + 1 + w.length <= r) line += ' ' + w;
      else { parts.push(line); line = w; }
    }
    parts.push(line);
    return parts;
  };
  for (const seg of segments.map((s) => String(s ?? '')).filter((s) => s.length)) {
    if (cur.length && cur.length + 2 + seg.length <= room()) { cur += '  ' + seg; continue; }
    if (cur.length) flush();
    if (seg.length <= room()) { cur = seg; continue; }
    const parts = wrapWords(seg, room());
    for (let i = 0; i < parts.length - 1; i++) { out.push(prefix() + parts[i]); first = false; }
    cur = parts[parts.length - 1];
  }
  flush();
  return out;
}

const omittedText = (omitted) => Object.entries(omitted).filter(([, v]) => v > 0).map(([k, v]) => k + ' ' + v).join(', ') || 'nothing';

export function renderDemo(result, { manualTestCommand = MANUAL_TEST_COMMAND } = {}) {
  const lines = [];
  lines.push('workbench_context  symbol ' + result.symbol + '  anchor ' + result.anchor + '  intent ' + result.intent);
  lines.push('budget  up to ' + result.limits.maxFiles + ' files / ' + result.limits.maxBytes + ' bytes');
  lines.push(...row('definition  ', result.definition
    ? [locate({ path: result.definition.path, ranges: [{ startLine: result.definition.startLine, endLine: result.definition.endLine }] }) + '  ' + result.definition.kind + (result.definition.exported ? ', exported' : ''), '(confidence: ' + result.definition.confidence + ')']
    : ['none']));
  for (const e of result.evidence.filter((x) => x.kind !== 'definition')) {
    lines.push(...row(e.kind.padEnd(9) + ' ', [locate(e), e.reason, '[' + e.score + ']']));
  }
  if (!result.evidence.some((e) => e.kind === 'definition' && e.path === (result.definition ? result.definition.path : ''))) lines.push('definition file was not included in the returned excerpts');
  if (result.shadowed.length) {
    lines.push('');
    lines.push('same-name declarations not reached from the anchor (excluded on purpose):');
    for (const s of result.shadowed) lines.push(...row('  ', [s.path + ':' + s.line, s.kind + ' ' + result.symbol, s.reason]));
  }
  lines.push('');
  lines.push(...row('tests found by the selector  ', [result.tests.length ? result.tests.join(', ') : 'none']));
  lines.push(...row('usage  ', [result.usage.files + ' files, ' + result.usage.bytes + ' of ' + result.limits.maxBytes + ' bytes, ~' + result.usage.estimatedTokensApprox + ' tokens (approx)', 'partial ' + result.partial]));
  if (result.aliases.length) lines.push(...row('aliases in use  ', [result.aliases.join(', ')]));
  for (const p of result.plan) lines.push(...row('plan [' + p.status + ']  ', p.cmd ? [p.cmd, '- ' + p.reason] : [p.reason]));
  lines.push('');
  lines.push(...row('omitted  ', [omittedText(result.omitted), result.partialReasons.length ? '(' + result.partialReasons.join(', ') + ')' : '']));
  lines.push(...row('scan  ', [result.stats.files + ' files indexed, ' + result.stats.itemsRanked + ' candidates ranked, ' + result.stats.edgesConsidered + ' import edges considered' + (result.stats.stopped ? ', scan stopped: ' + result.stats.stopped : '')]));
  lines.push('');
  lines.push(...row('test command (manual advice)  ', [manualTestCommand]));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// --compare: the same query before and after one import is rerouted.
// ---------------------------------------------------------------------------

const scrubEnv = () => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return env; };

// Apply one literal replacement to a file inside a disposable copy. Exactly one occurrence
// is required: a silently applied zero-match edit would make the "after" run a copy of
// the "before" run and prove nothing.
export async function applyReroute(dir, reroute) {
  const target = join(dir, reroute.file);
  const before = await readFile(target, 'utf8');
  const parts = before.split(reroute.find);
  if (parts.length !== 2) throw new Error('reroute expected exactly one match in ' + reroute.file + ', found ' + (parts.length - 1));
  await writeFile(target, parts[0] + reroute.replace + parts[1], 'utf8');
  return target;
}

// Run the example's own behavior check inside a disposable copy of the example.
// The plugin never executes repository code; this check is the demo's, and it runs a copy.
export function findPython() {
  const candidates = process.platform === 'win32' ? [['python', []], ['py', ['-3']], ['python3', []]] : [['python3', []], ['python', []]];
  for (const [cmd, pre] of candidates) {
    try {
      const r = spawnSync(cmd, [...pre, '--version'], { encoding: 'utf8', timeout: 15000 });
      if (r.status === 0) return { cmd, pre, version: (r.stdout || r.stderr || '').trim() };
    } catch { /* try the next interpreter */ }
  }
  return null;
}

function runBehaviorCheck(example, cwd) {
  const runtime = example.behavior.runtime === 'python' ? findPython() : { cmd: process.execPath, pre: [], version: 'node ' + process.version };
  if (!runtime) return { skipped: 'no python interpreter on PATH (tried ' + (process.platform === 'win32' ? 'python, py -3, python3' : 'python3, python') + ')' };
  const args = [...runtime.pre, ...example.behavior.args];
  const r = spawnSync(runtime.cmd, args, { cwd, encoding: 'utf8', env: scrubEnv(), timeout: 120000 });
  const out = String(r.stdout ?? '') + String(r.stderr ?? '');
  const failing = example.behavior.failing ? example.behavior.failing(out) : [];
  const counts = example.behavior.counts ? example.behavior.counts(out) : null;
  return { cmd: example.behavior.label, exit: r.status, counts, failing, output: out.trim().split('\n').slice(-6).join('\n') };
}

async function runCompare(example, { root }) {
  const before = await example.run({ root });
  // Build the overlay by applying the replacement to the real file content in memory only.
  const source = await readFile(join(root, example.reroute.file), 'utf8');
  const parts = source.split(example.reroute.find);
  if (parts.length !== 2) throw new Error('reroute expected exactly one match in ' + example.reroute.file + ', found ' + (parts.length - 1));
  const overlay = { [example.reroute.file]: parts[0] + example.reroute.replace + parts[1] };
  const after = await example.run({ root, overlay });

  // Behavior: two disposable copies, one untouched, one with the same edit applied on disk.
  const work = await mkdtemp(join(tmpdir(), 'dsh-workbench-compare-'));
  let behavior;
  try {
    const plain = join(work, 'before');
    const edited = join(work, 'after');
    await cp(root, plain, { recursive: true });
    await cp(root, edited, { recursive: true });
    await applyReroute(edited, example.reroute);
    const b = runBehaviorCheck(example, plain);
    const a = runBehaviorCheck(example, edited);
    behavior = { before: b, after: a };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return { example: example.name, root, anchor: example.query.anchor, symbol: example.query.symbol, limits: before.limits, reroute: { file: example.reroute.file, shown: example.reroute.shown }, before, after, behavior };
}

// Assertions for the before/after pair. `spec` holds the expectations written from the
// example's source: the call site must not move while the definition must.
export function verifyCompare(result, spec) {
  const failures = [];
  const expect = (cond, message) => { if (!cond) failures.push(message); };
  const before = result.before;
  const after = result.after;
  const callerOf = (r) => r.evidence.find((e) => e.kind === 'caller');
  const defOf = (r) => r.definition || null;
  expect(before.ok === true && after.ok === true, 'selector returned an error result');
  expect(!!defOf(before) && defOf(before).path === spec.beforeDef, 'before: definition must be ' + spec.beforeDef + ' (got ' + (defOf(before) ? defOf(before).path : 'none') + ')');
  expect(!!defOf(after) && defOf(after).path === spec.afterDef, 'after: definition must move to ' + spec.afterDef + ' (got ' + (defOf(after) ? defOf(after).path : 'none') + ')');
  expect(!!callerOf(before) && !!callerOf(after), 'the aliased caller must be found on both sides of the reroute');
  const cb = callerOf(before), ca = callerOf(after);
  expect(!!cb && !!ca && cb.path === spec.caller && ca.path === spec.caller, 'the caller file must be ' + spec.caller + ' on both sides');
  expect(!!cb && !!ca && cb.alias === 'permitted' && ca.alias === 'permitted', 'the caller must still be reported under the alias permitted');
  // The call line is read from the reason text ("uses it at line N"), which is the line the
  // selector chose as the real use - not the first line of the returned excerpt.
  const callLine = (e) => { const m = e && /uses it at line (\d+)$/.exec(e.reason); return m ? Number(m[1]) : null; };
  expect(callLine(cb) === spec.callLine && callLine(ca) === spec.callLine, 'the call site must stay on line ' + spec.callLine + ' on both sides (before ' + callLine(cb) + ', after ' + callLine(ca) + ')');
  // Symmetric invariant: each side's definition disappears from evidence on the other side
  // and is disclosed under shadowed instead - the selector notices, the call site does not move.
  for (const [label, side, other] of [['before', before, spec.afterDef], ['after', after, spec.beforeDef]]) {
    expect(side.shadowed.some((s) => s.path === other), label + ': the rule that is not imported on this side (' + other + ') must be disclosed under shadowed');
    expect(!side.evidence.some((e) => e.path === other), label + ': the rule that is not imported on this side (' + other + ') must not be returned as evidence');
    expect(!!defOf(side) && !side.evidence.some((e) => e.kind === 'definition' && e.path !== defOf(side).path), label + ': exactly one definition may be returned');
  }
  expect(before.tests.length === spec.beforeTests && after.tests.length === spec.afterTests, 'tests found: before ' + before.tests.length + ' (expected ' + spec.beforeTests + '), after ' + after.tests.length + ' (expected ' + spec.afterTests + ')');
  for (const [label, r] of [['before', before], ['after', after]]) {
    expect(r.usage.files <= spec.limits.maxFiles, label + ': file cap exceeded');
    expect(r.usage.bytes <= spec.limits.maxBytes, label + ': byte cap exceeded');
    expect(r.evidence.every((e) => isInside('', e.path)), label + ': evidence paths must stay inside the example root');
  }
  const b = result.behavior.before; const a = result.behavior.after;
  if (b.skipped || a.skipped) {
    expect(!!(b.skipped && a.skipped), 'behavior: one side ran the check and the other did not');
  } else {
    expect(b.exit === 0, 'behavior: the untouched example must pass its own check (exit ' + b.exit + ')');
    expect(a.exit !== 0, 'behavior: the rerouted copy must FAIL its own check (exit ' + a.exit + ')');
    expect(a.failing.join(' | ').includes(spec.behaviorFailing), 'behavior: the failing check must name "' + spec.behaviorFailing + '" (got ' + JSON.stringify(a.failing) + ')');
  }
  return failures;
}

const cell = (s) => String(s ?? '-');
// Wrap a table cell at column boundaries (`  `), then at words, then hard at the cap. A cell
// keeps its text in order; nothing is dropped to make it fit.
function wrapCell(text, cap) {
  const out = [];
  let cur = '';
  const flush = () => { if (cur.length) { out.push(cur); cur = ''; } };
  for (const seg of String(text).split('  ').filter((s) => s.length)) {
    if (cur.length && cur.length + 2 + seg.length <= cap) { cur += '  ' + seg; continue; }
    flush();
    if (seg.length <= cap) { cur = seg; continue; }
    for (const w of seg.split(' ')) {
      if (!cur.length) cur = w;
      else if (cur.length + 1 + w.length <= cap) cur += ' ' + w;
      else { out.push(cur); cur = w; }
    }
  }
  flush();
  if (!out.length) out.push('');
  return out.flatMap((l) => (l.length <= cap ? [l] : (l.match(new RegExp('.{1,' + cap + '}', 'g')) ?? [''])));
}

// Render a table inside TRANSCRIPT_WIDTH columns. Column widths come from the cells; when the
// natural widths do not fit, the data columns shrink evenly and cells wrap instead of bleeding.
function table(rows, width = TRANSCRIPT_WIDTH) {
  const ncol = Math.max(...rows.map((r) => r.length));
  const pad = rows.map((r) => r.map((c) => cell(c)));
  const natural = [];
  for (let i = 0; i < ncol; i++) natural[i] = Math.max(...pad.map((r) => (r[i] ?? '').length));
  const labelW = natural[0] + 2;
  const room = width - labelW - 2 * (ncol - 2);
  const caps = natural.slice(1);
  // Only when the natural widths do not fit: shrink the currently widest column by one until
  // they do, so a column that fits is never squeezed and every column shrinks evenly.
  while (caps.reduce((a, b) => a + b, 0) > room) {
    const widest = Math.max(...caps);
    if (widest <= 8) break;
    caps[caps.indexOf(widest)] = widest - 1;
  }
  const wrapped = pad.map((r) => r.map((c, i) => (i === 0 ? [c] : wrapCell(c, caps[i - 1]))));
  const out = [];
  for (const r of wrapped) {
    const height = Math.max(...r.map((c) => c.length));
    for (let li = 0; li < height; li++) {
      let line = '';
      r.forEach((c, i) => {
        const t = c[li] ?? '';
        line += i === r.length - 1 ? t : t.padEnd(i === 0 ? labelW : caps[i - 1] + 2);
      });
      out.push(line.replace(/\s+$/, ''));
    }
  }
  return out;
}

export function renderCompare(result) {
  const b = result.before; const a = result.after;
  const lines = [];
  const defCell = (r) => (r.definition ? r.definition.path + ':' + r.definition.startLine + '-' + r.definition.endLine + '  ' + r.definition.kind : 'none');
  const callerCell = (r) => { const c = r.evidence.find((e) => e.kind === 'caller'); return c ? c.path + ':' + c.ranges[0].startLine + '  (alias ' + c.alias + ')' : 'none'; };
  const importerCell = (r) => { const i = r.evidence.find((e) => e.kind === 'importer'); return i ? i.path + ':' + i.ranges[0].startLine : 'none'; };
  const decoyCell = (r) => (r.shadowed.length ? r.shadowed.map((s) => s.path + ':' + s.line).join(', ') : 'none');
  lines.push('workbench_context  before/after reroute  symbol ' + result.symbol + '  anchor ' + result.anchor);
  lines.push('budget  up to ' + result.limits.maxFiles + ' files / ' + result.limits.maxBytes + ' bytes (identical request both times)');
  const shownParts = result.reroute.shown.split('->').map((s) => s.trim());
  lines.push(...row('edit    ', [result.reroute.file, shownParts[0], '->  ' + (shownParts[1] ?? '')]));
  const omittedCell = (r) => omittedText(r.omitted);
  lines.push('');
  lines.push(...table([
    ['', 'before', 'after (rerouted)'],
    ['definition', defCell(b), defCell(a)],
    ['call site', callerCell(b), callerCell(a)],
    ['re-export', importerCell(b), importerCell(a)],
    ['tests found', b.tests.join(', ') || 'none', a.tests.join(', ') || 'none'],
    ['excluded same-name', decoyCell(b), decoyCell(a)],
    ['omitted', omittedCell(b), omittedCell(a)],
    ['usage', b.usage.files + ' files, ' + b.usage.bytes + ' bytes', a.usage.files + ' files, ' + a.usage.bytes + ' bytes'],
  ]));
  lines.push('');
  lines.push('behavior check  ' + (result.behavior.before.skipped ? 'SKIPPED: ' + result.behavior.before.skipped : result.behavior.before.cmd));
  if (!result.behavior.before.skipped) {
    const fmt = (x) => 'exit ' + x.exit + (x.counts && x.counts.tests !== null ? '  (' + x.counts.tests + ' checks, ' + x.counts.failed + ' failed)' : x.counts ? '  (' + x.counts.failed + ' failed)' : '');
    lines.push(...table([
      ['  exit', fmt(result.behavior.before), fmt(result.behavior.after)],
      ['  failing check', result.behavior.before.failing.join(', ') || 'none', result.behavior.after.failing.join(', ') || 'none'],
    ]));
  }
  lines.push('');
  return lines.join('\n');
}

const CHECKOUT_SPEC = {
  name: 'checkout',
  root: EXAMPLE_ROOT,
  query: DEMO_QUERY,
  reroute: CHECKOUT_REROUTE,
  run: runDemo,
  verify: verifyDemo,
  render: renderDemo,
  compareSpec: { beforeDef: 'shop/policy.js', afterDef: 'archive/policy.js', caller: 'app/checkout.js', callLine: 4, beforeTests: 1, afterTests: 0, limits: DEMO_QUERY.limits, behaviorFailing: 'blocks a cart that has not been paid for' },
  behavior: {
    runtime: 'node',
    label: 'node --test test/checkout.test.js',
    args: ['--test', '--test-reporter=tap', 'test/checkout.test.js'],
    counts: (out) => { const t = out.match(/# tests (\d+)/); const f = out.match(/# fail (\d+)/); return t && f ? { tests: Number(t[1]), failed: Number(f[1]) } : null; },
    failing: (out) => [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim()),
  },
  manualTestCommand: MANUAL_TEST_COMMAND,
  fragment: 'examples/checkout',
};

const PY_SPEC = {
  name: 'subscriptions',
  root: PY_EXAMPLE_ROOT,
  query: PY_DEMO_QUERY,
  reroute: PY_REROUTE,
  run: runPythonDemo,
  verify: verifyPythonDemo,
  render: (result) => renderDemo(result, { manualTestCommand: PY_MANUAL_TEST_COMMAND }),
  compareSpec: { beforeDef: 'subscriptions/policy.py', afterDef: 'subscriptions/legacy.py', caller: 'app/access.py', callLine: 5, beforeTests: 1, afterTests: 1, limits: PY_DEMO_QUERY.limits, behaviorFailing: 'test_denies_a_subscription_that_has_not_been_paid_for' },
  behavior: {
    runtime: 'python',
    label: 'python -m tests.test_access',
    args: ['-m', 'tests.test_access'],
    counts: (out) => { const f = out.match(/^(\d+) test\(s\) failed$/m); return f ? { tests: null, failed: Number(f[1]) } : { tests: null, failed: 0 }; },
    failing: (out) => [...out.matchAll(/^FAIL (.+)$/gm)].map((m) => m[1].trim()),
  },
  manualTestCommand: PY_MANUAL_TEST_COMMAND,
  fragment: 'examples/subscriptions',
};

export const EXAMPLES = Object.freeze({ checkout: CHECKOUT_SPEC, subscriptions: PY_SPEC });
export const DEFAULT_EXAMPLE = 'checkout';

function parseArgs(argv) {
  const out = { json: false, compare: false, example: DEFAULT_EXAMPLE, root: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--compare') out.compare = true;
    else if (a === '--root' && argv[i + 1]) out.root = resolve(argv[++i]);
    else if (a === '--example' && argv[i + 1]) out.example = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error('unknown argument: ' + a + ' (try --help)');
  }
  return out;
}

const USAGE = [
  'node scripts/demo.mjs [--json] [--compare] [--example checkout|subscriptions] [--root <dir>]',
  'Runs the shipped selector (lib/indexer.mjs + lib/selector.mjs) on a bundled example and checks the expected answer.',
  '--compare reroutes one re-export in memory, reruns the same request, and runs the example\'s own',
  'behavior check on two disposable copies to show whether the outcome changed.',
  '--root runs against a copy of the example (for copies only).',
  'Exit codes: 0 assertions pass, 1 an assertion failed, 2 the demo could not run.',
].join('\n');

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { console.error(String(err.message)); return 2; }
  if (args.help) { console.log(USAGE); return 0; }
  const example = EXAMPLES[args.example];
  if (!example) { console.error('unknown example: ' + args.example + ' (choose ' + Object.keys(EXAMPLES).join(' or ') + ')'); return 2; }
  const root = args.root ?? example.root;
  if (args.compare) {
    let result;
    try { result = await runCompare(example, { root }); } catch (err) { console.error('compare could not run: ' + String(err && err.message ? err.message : err)); return 2; }
    const failures = verifyCompare(result, example.compareSpec);
    if (args.json) { console.log(JSON.stringify({ ok: failures.length === 0, failures, result }, null, 2)); return failures.length ? 1 : 0; }
    console.log(renderCompare(result));
    if (failures.length) {
      console.log('COMPARE FAILED (' + failures.length + ')');
      for (const f of failures) console.log('  x ' + f);
      return 1;
    }
    console.log('compare passed: the definition and the behavior flipped, the call site stayed put.');
    if (result.behavior.before.skipped) console.log('note: ' + result.behavior.before.skipped + ' - the selection assertions passed, the behavior check did not run');
    return 0;
  }
  let result;
  try { result = await example.run({ root }); } catch (err) { console.error('demo could not run: ' + String(err && err.message ? err.message : err)); return 2; }
  const failures = example.verify(result);
  if (args.json) { console.log(JSON.stringify({ ok: failures.length === 0, failures, result }, null, 2)); return failures.length ? 1 : 0; }
  console.log(example.render(result));
  console.log('');
  if (failures.length) {
    console.log('SELF-CHECK FAILED (' + failures.length + ')');
    for (const f of failures) console.log('  x ' + f);
    return 1;
  }
  console.log('self-check passed: the answer is asserted in scripts/demo.mjs, not read from the result.');
  console.log('example  ' + example.fragment);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
