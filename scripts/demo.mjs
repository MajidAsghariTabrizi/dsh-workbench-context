#!/usr/bin/env node
// scripts/demo.mjs - the first-run example: one symbol, one small tree, the real selector.
//
// Standalone: plain Node (>= 22), no dependencies, no model key, no network, no writes.
// The plugin itself runs on the host's guarded FileSystem service (lib/host-fs.mjs); this
// script wires a tiny read-only adapter over the example directory so the same selection
// logic the plugin ships can be tried without installing DSH. The adapter never resolves
// a path outside the root it was given.
//
// Usage (from any working directory; paths are resolved from this file's location):
//   node scripts/demo.mjs              human-readable result + self-check
//   node scripts/demo.mjs --json       the same result as JSON
//   node scripts/demo.mjs --root <dir> run against a copy of the example directory
//
// Exit codes: 0 assertions pass, 1 an assertion failed, 2 the demo could not run.

import { readdir, readFile, lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, sep } from 'node:path';
import { buildIndex, isInside } from '../lib/indexer.mjs';
import { selectContext } from '../lib/selector.mjs';

export const EXAMPLE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'checkout');
export const DEMO_QUERY = Object.freeze({
  anchor: 'app/checkout.js',
  symbol: 'canOrder',
  intent: 'change',
  limits: Object.freeze({ maxFiles: 4, maxBytes: 4000, includeMentions: false }),
});
// The example's own test command. The selector did not identify it: these tests exercise
// checkout(), not canOrder(), so the command is advice, not a finding.
export const MANUAL_TEST_COMMAND = 'node --test examples/checkout/test/checkout.test.js';

// Read-only adapter limited to one root. A path that resolves outside the root is refused
// before anything is read, and symlinks are reported as such so the indexer can skip them.
export function makeExampleFs(root = EXAMPLE_ROOT) {
  const abs = (rel) => {
    const p = resolve(root, rel);
    if (p !== root && !p.startsWith(root + sep)) {
      throw Object.assign(new Error('refused: path leaves the example root: ' + rel), { code: 'DEMO_PATH_ESCAPE' });
    }
    return p;
  };
  return {
    root,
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
      const buf = await readFile(abs(rel));
      return Number.isInteger(maxBytes) && maxBytes >= 0 ? buf.subarray(0, maxBytes) : buf;
    },
  };
}

// The production pipeline: index the bounded tree, then rank candidates and spend the
// file/byte budget afterwards (lib/indexer.mjs + lib/selector.mjs).
export async function runDemo({ root = EXAMPLE_ROOT } = {}) {
  const index = await buildIndex(makeExampleFs(root), '', {}, { anchor: DEMO_QUERY.anchor });
  return selectContext(index, { ...DEMO_QUERY });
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

const locate = (e) => e.path + ':' + e.ranges[0].startLine + (e.ranges[0].endLine > e.ranges[0].startLine ? '-' + e.ranges[0].endLine : '');

export function renderDemo(result) {
  const lines = [];
  lines.push('workbench_context  symbol ' + result.symbol + '  anchor ' + result.anchor + '  intent ' + result.intent);
  lines.push('budget  up to ' + result.limits.maxFiles + ' files / ' + result.limits.maxBytes + ' bytes');
  lines.push('definition  ' + (result.definition ? locate({ path: result.definition.path, ranges: [{ startLine: result.definition.startLine, endLine: result.definition.endLine }] }) + '  ' + result.definition.kind + (result.definition.exported ? ', exported' : '') + '  (confidence: ' + result.definition.confidence + ')' : 'none'));
  for (const e of result.evidence.filter((x) => x.kind !== 'definition')) {
    lines.push(e.kind.padEnd(11) + ' ' + locate(e) + '  ' + e.reason + '  [score ' + e.score + ']');
  }
  if (!result.evidence.some((e) => e.kind === 'definition' && e.path === (result.definition ? result.definition.path : ''))) lines.push('definition file was not included in the returned excerpts');
  if (result.shadowed.length) {
    lines.push('');
    lines.push('same-name declarations not reached from the anchor (excluded on purpose):');
    for (const s of result.shadowed) lines.push('  ' + s.path + ':' + s.line + '  ' + s.kind + ' ' + result.symbol + '  ' + s.reason);
  }
  lines.push('');
  lines.push('tests found by the selector  ' + (result.tests.length ? result.tests.join(', ') : 'none'));
  lines.push('usage  ' + result.usage.files + ' files, ' + result.usage.bytes + ' of ' + result.limits.maxBytes + ' bytes, ~' + result.usage.estimatedTokensApprox + ' tokens (approx)  partial ' + result.partial);
  if (result.aliases.length) lines.push('aliases in use  ' + result.aliases.join(', '));
  for (const p of result.plan) lines.push('plan [' + p.status + ']  ' + (p.cmd ? p.cmd + '  - ' + p.reason : p.reason));
  const omittedTotal = Object.values(result.omitted).reduce((a, b) => a + b, 0);
  lines.push('');
  lines.push('omitted  ' + (omittedTotal ? JSON.stringify(result.omitted) : 'nothing') + (result.partialReasons.length ? '  (' + result.partialReasons.join(', ') + ')' : ''));
  lines.push('scan  ' + result.stats.files + ' files indexed, ' + result.stats.itemsRanked + ' candidates ranked, ' + result.stats.edgesConsidered + ' import edges considered' + (result.stats.stopped ? ', scan stopped: ' + result.stats.stopped : ''));
  lines.push('');
  lines.push('test command (manual advice, not a plugin finding)  ' + MANUAL_TEST_COMMAND);
  lines.push('');
  return lines.join('\n');
}
function parseArgs(argv) {
  const out = { json: false, root: EXAMPLE_ROOT };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') out.json = true;
    else if (argv[i] === '--root' && argv[i + 1]) out.root = resolve(argv[++i]);
    else if (argv[i] === '--help' || argv[i] === '-h') out.help = true;
    else throw new Error('unknown argument: ' + argv[i] + ' (try --help)');
  }
  return out;
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { console.error(String(err.message)); return 2; }
  if (args.help) {
    console.log('node scripts/demo.mjs [--json] [--root <dir>]');
    console.log('Runs the shipped selector (lib/indexer.mjs + lib/selector.mjs) on examples/checkout and checks the expected answer.');
    return 0;
  }
  let result;
  try { result = await runDemo({ root: args.root }); } catch (err) { console.error('demo could not run: ' + String(err && err.message ? err.message : err)); return 2; }
  const failures = verifyDemo(result);
  if (args.json) {
    console.log(JSON.stringify({ ok: failures.length === 0, failures, result }, null, 2));
    return failures.length ? 1 : 0;
  }
  console.log(renderDemo(result));
  console.log('');
  if (failures.length) {
    console.log('SELF-CHECK FAILED (' + failures.length + ')');
    for (const f of failures) console.log('  x ' + f);
    return 1;
  }
  console.log('self-check passed: the expected answer is asserted in scripts/demo.mjs, independently of the selector scores.');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}