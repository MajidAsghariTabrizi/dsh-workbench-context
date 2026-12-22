import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
const [pluginPath, snapshotsPath] = process.argv.slice(2)
if (!pluginPath || !snapshotsPath) throw Error('Usage: node scripts/field-probe.mjs PLUGIN_DIR SNAPSHOTS_DIR')
const from = rel => import(pathToFileURL(resolve(pluginPath, rel)).href)
const {makeExampleFs} = await from('scripts/demo.mjs')
const {buildIndex} = await from('lib/indexer.mjs')
const {selectContext} = await from('lib/selector.mjs')
const cases = [
  ['free-best-router','src/server.mjs','parseSessionId'],
  ['universal-engineering-agent','src/kernel.mjs','planMission'],
  ['credence','src/cli.ts','pulse'],
  ['bandpass','src/compile.ts','rankAll'],
  ['flask','src/flask/cli.py','get_load_dotenv'],
  ['chi','mux.go','NewRouteContext']
]
for (const [repo,anchor,symbol] of cases) {
  try {
    const fs = makeExampleFs(join(snapshotsPath, repo))
    const index = await buildIndex(fs, '', {}, {anchor})
    for (const [maxFiles,maxBytes] of [[4,4000],[8,8000]]) {
      const q = selectContext(index, {anchor,symbol,intent:'change',limits:{maxFiles,maxBytes}})
      if (!q.ok) throw Error(q.error?.code || 'selection failed')
      const rows = q.evidence.map(e => [e.kind,e.path,e.reason])
      console.log(JSON.stringify({repo,anchor,symbol,maxFiles,maxBytes,
        def:q.definition?.path,line:q.definition?.startLine,partial:q.partial,
        reasons:q.partialReasons,warnings:q.warnings,omitted:q.omitted,usage:q.usage,
        stopped:index.stats.stopped,unresolved:index.unresolved.filter(e=>e.from===anchor).length,
        totalRows:rows.length,distinctRows:new Set(rows.map(r=>JSON.stringify(r))).size,rows}))
    }
  } catch(e) { console.error(repo, e.message); process.exitCode = 1 }
}
