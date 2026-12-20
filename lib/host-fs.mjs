// Bridges the host FileSystem service (ctx.fs) to the indexer's small adapter contract.
// Every path is resolved through the service against the SESSION workspace; the process
// directory is never used as a base and nothing outside the workspace is opened.
const joinPosix = (a, b) => (a ? a + '/' + b : b);

export function makeHostFs(fs, rootCwd, signal) {
  const targets = new Map();
  const root = fs.resolve(rootCwd, { signal });
  const targetOf = (rel) => {
    if (!targets.has(rel)) targets.set(rel, rel ? root.then(() => fs.resolve(rel, { cwd: rootCwd, signal })) : root);
    return targets.get(rel);
  };
  const diag = { readErrors: 0, denied: 0, lastReadError: null };
  return {
    diag,
    root,
    async listDir(rel) {
      const entries = await fs.listDir(await targetOf(rel), signal);
      const out = [];
      for (const e of entries) {
        const type = e.type === 'directory' ? 'dir' : e.type === 'file' ? 'file' : 'other';
        let symlink = false;
        if (type === 'dir') {
          try { symlink = (await fs.lstat(joinPosix(rel, e.name), { cwd: rootCwd, signal }, signal)).type === 'symlink'; }
          catch { symlink = true; diag.denied++; }
        }
        out.push({ name: e.name, type, symlink, size: e.size });
      }
      return out;
    },
    async readFileBytes(rel, maxBytes) {
      try { return await fs.readBytes(await targetOf(rel), signal, maxBytes); }
      catch (err) { diag.readErrors++; if (err?.code === 'FS_PERMISSION_DENIED' || err?.code === 'FS_SANDBOX_DENIED') diag.denied++; diag.lastReadError = { path: rel, code: err?.code ?? null, message: String(err?.message ?? err).slice(0, 200) }; throw err; }
    },
  };
}
