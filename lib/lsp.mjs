// Optional semantic upgrade through the host LSP service. Nothing here is required: when no
// provider is registered (LSP_UNAVAILABLE), the request times out, or the service is not
// mounted, the selector stays on its static evidence and says so in the output.
export const LSP_TIMEOUT_MS = 4000;

function relFromUri(uri, rootCwd) {
  try {
    const u = new URL(uri);
    let p = decodeURIComponent(u.pathname);
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    p = p.replaceAll('\\', '/').replace(/\/$/, '');
    const root = rootCwd.replaceAll('\\', '/').replace(/\/$/, '');
    return p.startsWith(root + '/') ? p.slice(root.length + 1) : p === root ? '' : null;
  } catch { return null; }
}

export async function semanticFor(ctx, { rootCwd, anchorRel, symbol, line, character, usePosition }, signal) {
  const out = { available: false, provider: null, reason: null, queries: 0, definition: null, references: [] };
  const lsp = ctx.lsp;
  if (!lsp || typeof lsp.query !== 'function') { out.reason = 'LSP_NOT_MOUNTED'; return out; }
  const fs = ctx.fs;
  const sig = AbortSignal.any([signal, AbortSignal.timeout(LSP_TIMEOUT_MS)].filter(Boolean));
  const absOf = async (rel) => fs.processPath(await fs.resolve(rel, { cwd: rootCwd, signal: sig }));
  const query = async (operation, path, l, c) => {
    out.queries++;
    const res = await lsp.query({ operation, filePath: await absOf(path), position: { line: Math.max(0, l - 1), character: Math.max(0, c - 1) }, workspaceRoot: rootCwd }, sig);
    if (res?.kind !== 'locations') return [];
    return res.locations.map((x) => ({ path: relFromUri(x.uri, rootCwd), line: x.range.start.line + 1, character: x.range.start.character + 1 })).filter((x) => x.path !== null);
  };
  try {
    if (usePosition && anchorRel) {
      const defs = await query('goToDefinition', anchorRel, line, character);
      if (defs[0]) {
        out.definition = { path: defs[0].path, line: defs[0].line };
        out.references = await query('findReferences', defs[0].path, defs[0].line, defs[0].character);
      } else out.reason = 'LSP_NO_DEFINITION_AT_POSITION';
    } else if (anchorRel && usePosition === false && symbol) {
      out.reason = 'LSP_SKIPPED_NO_POSITION';
    }
    out.available = out.definition !== null;
    if (out.available) out.reason = null;
  } catch (err) {
    out.available = false;
    out.reason = err?.code ?? (err?.name === 'TimeoutError' || sig.aborted ? 'LSP_TIMEOUT' : 'LSP_ERROR');
  }
  return out;
}
