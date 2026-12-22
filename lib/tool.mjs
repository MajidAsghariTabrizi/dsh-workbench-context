// The workbench_context tool: a thin DSH adapter around the pure selector.
import { buildIndex } from './indexer.mjs';
import { selectContext, DEFAULT_QUERY_LIMITS } from './selector.mjs';
import { makeHostFs } from './host-fs.mjs';
import { semanticFor } from './lsp.mjs';
import { renderResult } from './render.mjs';

export const TOOL_NAME = 'workbench_context';
export const DESCRIPTION = 'Bounded code context for changing a symbol: the ranked definition, affected callers (including aliased and cross-package imports through re-export barrels), covering tests, excluded same-name distractors and a short verification plan — within a strict file/byte budget. Read-only; static analysis plus the language server when one is registered.';
export const PARAMETERS = {
  anchor: { type: 'string', description: 'Workspace-relative file being changed or read, e.g. packages/beta/src/checkout.ts. Required unless symbol is given.' },
  symbol: { type: 'string', description: 'Name to analyse. Omit to use the word at line/character, or the primary declaration of anchor.' },
  line: { type: 'integer', description: '1-based line in anchor; with symbol omitted, the identifier at this position is analysed.' },
  character: { type: 'integer', description: '1-based UTF-16 character in line (default 1).' },
  intent: { type: 'string', enum: ['change', 'read', 'test'], description: 'change (default): include affected callers, tests and a verification plan; read: definition and direct context; test: tests and callers only.' },
  maxFiles: { type: 'integer', description: 'Evidence files to return (default ' + DEFAULT_QUERY_LIMITS.maxFiles + ', 0 returns none).' },
  maxBytes: { type: 'integer', description: 'UTF-8 bytes of excerpts to return (default ' + DEFAULT_QUERY_LIMITS.maxBytes + ', 0 returns none). Not model tokens.' },
  includeMentions: { type: 'boolean', description: 'Also list files that use the name without an import edge (default false).' },
};
const S = { type: 'string' }, SR = { type: 'string', required: true }, IR = { type: 'integer', required: true }, BR = { type: 'boolean', required: true }, SN = { oneOf: [{ type: 'string' }, { type: 'null' }] }, BN = { oneOf: [{ type: 'boolean' }, { type: 'null' }] };
const obj = (properties) => ({ type: 'object', additionalProperties: false, properties });
const RANGE = obj({ startLine: IR, endLine: IR, text: SR });
const EVIDENCE = obj({ kind: { type: 'string', enum: ['definition', 'caller', 'test', 'importer', 'mention'], required: true }, path: SR, score: IR, provenance: { type: 'string', enum: ['static', 'lsp'], required: true }, reason: SR, alias: S, via: S, ranges: { type: 'array', items: RANGE, required: true }, bytes: IR });
export const OUTPUT_SCHEMA = obj({
  ok: BR,
  error: obj({ code: SR, message: SR }),
  symbol: SN, symbolSource: SN, anchor: SN, intent: S,
  definition: { oneOf: [obj({ path: SR, startLine: IR, endLine: IR, kind: SR, exported: BN, provenance: SR, confidence: SR }), { type: 'null' }] },
  counts: obj({ definition: IR, callers: IR, tests: IR, importers: IR, mentions: IR }),
  evidence: { type: 'array', items: EVIDENCE, required: true },
  tests: { type: 'array', items: S, required: true },
  shadowed: { type: 'array', items: obj({ path: SR, line: IR, kind: SR, reason: SR, exported: BN }), required: true },
  plan: { type: 'array', items: obj({ step: SR, cmd: SN, reason: SR, status: SR }), required: true },
  aliases: { type: 'array', items: S, required: true },
  limits: obj({ maxFiles: IR, maxBytes: IR, maxExcerptLines: IR, contextLines: IR, maxCandidates: IR }),
  usage: obj({ files: IR, bytes: IR, estimatedTokensApprox: IR }),
  omitted: obj({ fileLimit: IR, byteLimit: IR, mentions: IR, commentOnly: IR, barrelNoUse: IR, candidateLimit: IR, shadowed: IR, emptyExcerpt: IR }),
  warnings: { type: 'array', items: S, required: true },
  partial: BR,
  partialReasons: { type: 'array', items: S, required: true },
  semantic: obj({ available: BR, reason: SN, queries: IR, provider: SN, references: IR }),
  stats: obj({ dirs: IR, files: IR, bytesRead: IR, manifests: IR, elapsedMs: IR, edgesConsidered: IR, filesWithMentions: IR, itemsRanked: IR, stopped: SN, skipped: obj({ dirs: IR, vendored: IR, secret: IR, denied: IR, tooLarge: IR, unsupported: IR, binary: IR, depth: IR }) }),
});

// Optional services are read through ctx.get(name): in cordis, touching ctx.<name> without
// declaring it in `inject` throws, and both `lsp` and `workingDirectory` are optional by design.
function service(ctx, name) {
  try { return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]; } catch { return undefined; }
}

// Session workspace: the rc.4 workingDirectory service when mounted, else the session header.
async function sessionCwd(ctx, exec) {
  try { const wd = service(ctx, 'workingDirectory'); if (wd?.ensure) return await wd.ensure(exec.agent, exec.signal); } catch { /* fall through */ }
  return exec.agent?.session?.header?.cwd ?? null;
}

function firstUse(index, anchor, symbol) {
  const f = anchor ? index.files.get(anchor) : null;
  if (!f?.text || !symbol) return null;
  const re = new RegExp('(?<![A-Za-z0-9_$])' + symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9_$])');
  const ls = f.text.split('\n');
  for (let i = 0; i < ls.length; i++) {
    const code = ls[i].replace(/\/\.*$|\/\.*?\*\//g, '');
    const m = code.match(re);
    if (m) return { line: i + 1, character: m.index + 1 };
  }
  return null;
}

export function resolveLimits(config, args) {
  const pick = (a, c, d) => Number.isInteger(a) ? a : Number.isInteger(c) ? c : d;
  const limits = { maxFiles: pick(args.maxFiles, config.maxFiles, DEFAULT_QUERY_LIMITS.maxFiles), maxBytes: pick(args.maxBytes, config.maxBytes, DEFAULT_QUERY_LIMITS.maxBytes), includeMentions: typeof args.includeMentions === 'boolean' ? args.includeMentions : !!config.includeMentions };
  return Number.isInteger(limits.maxFiles) && limits.maxFiles >= 0 && Number.isInteger(limits.maxBytes) && limits.maxBytes >= 0 ? limits : null;
}


// Every result carries the same shape: an error is a result with ok=false plus the error
// object, so the registry's output validation and the model see one stable contract.
const zeros = (keys) => Object.fromEntries(keys.map((k) => [k, 0]));
export function normalizeResult(r, limits) {
  if (r?.ok) return r;
  const skipped = zeros(['dirs', 'vendored', 'secret', 'denied', 'tooLarge', 'unsupported', 'binary', 'depth']);
  return {
    ok: false, error: r?.error ?? { code: 'UNKNOWN', message: String(r) }, symbol: null, symbolSource: null, anchor: r?.anchor ?? null, intent: 'change', definition: null,
    counts: zeros(['definition', 'callers', 'tests', 'importers', 'mentions']), evidence: [], tests: [], shadowed: [], plan: [], aliases: [],
    limits: { maxFiles: limits?.maxFiles ?? DEFAULT_QUERY_LIMITS.maxFiles, maxBytes: limits?.maxBytes ?? DEFAULT_QUERY_LIMITS.maxBytes, maxExcerptLines: DEFAULT_QUERY_LIMITS.maxExcerptLines, contextLines: DEFAULT_QUERY_LIMITS.contextLines, maxCandidates: DEFAULT_QUERY_LIMITS.maxCandidates },
    usage: { files: 0, bytes: 0, estimatedTokensApprox: 0 }, omitted: zeros(['fileLimit', 'byteLimit', 'mentions', 'commentOnly', 'barrelNoUse', 'candidateLimit', 'shadowed', 'emptyExcerpt']), warnings: [], partial: false, partialReasons: [],
    semantic: { available: false, reason: null, queries: 0, provider: null, references: 0 },
    stats: { ...zeros(['dirs', 'files', 'bytesRead', 'manifests', 'elapsedMs', 'edgesConsidered', 'filesWithMentions', 'itemsRanked']), stopped: null, skipped },
  };
}

export async function runTool(ctx, config, args, exec = {}) {
  const failWith = (code, message, extra) => normalizeResult({ ok: false, error: { code, message }, ...extra }, resolveLimits(config ?? {}, args ?? {}) ?? undefined);
  const signal = exec.signal ?? undefined;
  const limits = resolveLimits(config ?? {}, args ?? {});
  if (!limits) return failWith('INVALID_LIMITS', 'maxFiles and maxBytes must be non-negative integers');
  const cwd = await sessionCwd(ctx, exec);
  if (!cwd) return failWith('WORKSPACE_REQUIRED', 'the session has no workspace cwd; give anchor/symbol inside a workspace', { anchor: args.anchor ?? null });
  const hostFs = makeHostFs(ctx.fs, cwd, signal);
  try { await hostFs.root; } catch (err) { return failWith('WORKSPACE_UNREADABLE', String(err?.message ?? err).slice(0, 200), { anchor: args.anchor ?? null }); }
  const index = await buildIndex(hostFs, '', { maxElapsedMs: config.maxElapsedMs }, { signal, anchor: args.anchor ?? null });
  const query = { anchor: args.anchor, symbol: args.symbol, line: args.line, character: args.character, intent: args.intent, limits };
  let result = selectContext(index, query);
  if (!result.ok) result = normalizeResult(result, limits);
  let sem = { available: false, provider: null, reason: 'DISABLED', queries: 0, definition: null, references: [] };
  const lsp = service(ctx, 'lsp');
  if (result.ok && config.useLsp !== false && lsp && typeof lsp.query === 'function') {
    const explicit = Number.isInteger(args.line);
    const pos = explicit ? { line: args.line, character: args.character ?? 1 } : firstUse(index, args.anchor, result.symbol);
    if (pos) {
      sem = await semanticFor({ lsp, fs: ctx.fs }, { rootCwd: cwd, anchorRel: args.anchor ?? null, symbol: result.symbol, line: pos.line, character: pos.character, usePosition: true }, signal);
      if (sem.definition) result = selectContext(index, query, { semantic: { [result.symbol]: { definition: sem.definition, references: sem.references } } });
    } else sem.reason = 'LSP_NO_POSITION';
  } else if (config.useLsp === false) sem.reason = 'DISABLED'; else sem.reason = 'LSP_NOT_MOUNTED';
  result.semantic = { available: sem.available, reason: sem.reason, queries: sem.queries, provider: sem.provider, references: sem.references.length };
  if (hostFs.diag.readErrors) result.warnings.push('FS_READ_ERRORS:' + hostFs.diag.readErrors + (hostFs.diag.lastReadError ? ' last=' + hostFs.diag.lastReadError.code : ''));
  return result;
}

export function createTool(defineTool, ctx, config) {
  return defineTool({
    name: TOOL_NAME,
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: 'text', text: renderResult(value) }] },
    timeoutMs: config.timeoutMs,
    isConcurrencySafe: true,
    execute: (args, exec) => runTool(ctx, config, args, exec),
  });
}