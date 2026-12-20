// Short renderer: the text the model reads. Bounded by the same byte budget as the JSON.
const n = (x) => x ?? '';
export function renderResult(r) {
  if (!r.ok) return 'workbench_context: ' + r.error.code + ' — ' + r.error.message;
  const L = [];
  const d = r.definition;
  L.push('workbench_context ' + r.symbol + (r.symbolSource !== 'explicit' ? ' (from ' + r.symbolSource + (r.anchor ? ' ' + r.anchor + ':' + n(r.stats?.anchorLine) : '') + ')' : '') + (r.anchor ? ' — anchor ' + r.anchor : '') + ' — intent ' + r.intent);
  L.push(d ? 'Definition: ' + d.path + ':' + d.startLine + '-' + d.endLine + ' (' + d.kind + (d.exported ? ', exported' : '') + ', ' + d.provenance + ', ' + d.confidence + ')' : 'Definition: not found in the indexed sources' + (r.shadowed.length ? ' (' + r.shadowed.length + ' same-name declarations elsewhere)' : ''));
  L.push('Evidence: ' + r.counts.callers + ' caller(s), ' + r.counts.tests + ' test(s), ' + r.counts.importers + ' re-export(s), ' + r.counts.mentions + ' mention(s) — ' + r.usage.files + ' file(s), ' + r.usage.bytes + ' bytes (~' + r.usage.estimatedTokensApprox + ' tokens est.; limits ' + r.limits.maxFiles + ' files / ' + r.limits.maxBytes + ' bytes)' + (r.partial ? ' PARTIAL' : ''));
  r.evidence.forEach((e, i) => {
    L.push('');
    L.push((i + 1) + '. [' + e.kind + '] ' + e.path + (e.ranges.map((x) => x.startLine + '-' + x.endLine).join(',')) + ' — ' + e.reason + ' (' + e.provenance + (e.via ? ', via ' + e.via : '') + ')');
    for (const x of e.ranges) L.push(x.text.split('\n').map((l) => '   ' + l).join('\n'));
  });
  if (r.shadowed.length) L.push('', 'Excluded same-name declarations: ' + r.shadowed.map((s) => s.path + ':' + s.line + ' (' + s.reason + ')').join('; '));
  L.push('', 'Plan:'); r.plan.forEach((p, i) => L.push('  ' + (i + 1) + '. ' + p.step + (p.cmd ? ': ' + p.cmd : '') + ' — ' + p.reason + ' [' + p.status + ']'));
  if (r.warnings.length) L.push('Warnings: ' + r.warnings.join(' | '));
  if (r.partialReasons.length) L.push('Omitted: ' + r.partialReasons.join(', '));
  if (r.semantic) L.push('LSP: ' + (r.semantic.available ? 'verified definition + ' + (r.semantic.references ?? 0) + ' references (' + r.semantic.queries + ' queries)' : 'not used (' + (r.semantic.reason ?? 'n/a') + ')'));
  L.push('Scan: ' + r.stats.files + ' files, ' + r.stats.dirs + ' dirs, ' + r.stats.bytesRead + ' bytes read, ' + r.stats.edgesConsidered + ' edges, ' + r.stats.elapsedMs + ' ms' + (r.stats.stopped ? ', stopped: ' + r.stats.stopped : ''));
  return L.join('\n');
}
