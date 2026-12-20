#!/usr/bin/env node
// LIVE paired benchmark runner: 30 frozen tasks x 2 arms x 3 rounds = 180 task-runs through the real
// dsh CLI (headless). It SPENDS TOKENS; the operator starts it. Arm A = profile bench-a (dsh-base +
// dsh-headless), Arm B = bench-b (+ the dsh-workbench-context plugin bundle). Resumable: one ledger record per task-run
// (bench/live/ledger/<run-id>/<task>-r<round>-<arm>.json); a final record is skipped on resume.
// Sequential, round-major, arm order AB/BA alternating by round. Protocol: bench/live/PROTOCOL.md (repository-only: the live trial is not in the npm package).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARMS, EXIT, LEDGER_DIR, RUN_ID_RE, currentDefaultRoute, defaultRunId, loadManifest, parseArgs, parseSelection, routeId } from './live/lib/config.mjs';
import { RECORD_RE, buildPlan, loadRecords, runDir } from './live/lib/ledger.mjs';
import { describeSetup, setupProfiles } from './live/lib/setup.mjs';
import { runLive } from './live/lib/run.mjs';
import { buildSummary, printSummaryBrief, writeSummary } from './live/lib/summary.mjs';

const USAGE = [
  'usage: node bench/live.mjs setup | plan | run | summary | route',
  '  route   [--expect-route provider/model]      print the settings default model a headless run would use (no model call)',
  '  setup [--pack]                          create + verify profiles bench-a / bench-b (idempotent, no model call)',
  '  plan    [--tasks 01,02] [--rounds 1] [--run-id <id>] [--json]',
  '  run     [--tasks 01,02] [--rounds 1..3] [--dry-run] [--max-runs N] [--run-id <id>] --expect-route provider/model',
  '  summary [--run-id <id>|latest] [--tasks ..] [--rounds ..] [--expect-route provider/model]',
  'default run-id: live-YYYYMMDD-HHMMSS · ledger: bench/live/ledger/<run-id>/ · results: bench/live/results/',
].join('\n');

async function cmdSetup(args, log) {
  const v = await setupProfiles({ pack: !!args.pack, log });
  log('verification (--dump-config, no model call):');
  log(describeSetup(v));
  for (const a of ARMS) if (!v.arms[a].ok) log(`  ${v.arms[a].profile}: ${v.arms[a].error}`);
  log(v.ok ? 'setup OK' : 'setup FAILED');
  return v.ok ? EXIT.OK : EXIT.ERROR;
}

function cmdPlan(args, manifest, runId, selection, log) {
  const plan = buildPlan(selection.tasks, selection.rounds, manifest.map((t) => t.id));
  const statusOf = new Map(loadRecords(runId).map((r) => [`${r.task}-r${r.round}-${r.arm}`, r.status]));
  const rows = plan.map((p, i) => ({ seq: i + 1, ...p, record: statusOf.get(`${p.task}-r${p.round}-${p.arm}`) ?? null }));
  if (args.json) { log(JSON.stringify({ runId, selection, plan: rows }, null, 2)); return EXIT.OK; }
  log(`run-id ${runId} · ${plan.length} task-runs · sequential, round-major, arm order AB/BA alternating by round`);
  rows.forEach((p) => log(`${String(p.seq).padStart(3)}  ${p.task} r${p.round} ${p.arm}  ${p.armOrder} pair-pos ${p.positionInPair} matrix-pos ${String(p.orderPos).padStart(3)}${p.record ? `  record=${p.record}` : ''}`));
  return EXIT.OK;
}

function cmdSummary(args, manifest, runId, selection, log) {
  const records = loadRecords(runId);
  if (!records.length) throw new Error(`no ledger records under ${runDir(runId)} — nothing to summarize`);
  // Without --tasks/--rounds the selection is inferred from the records that exist.
  const allIds = manifest.map((t) => t.id);
  const tasks = args.tasks ? selection.tasks : allIds.filter((id) => records.some((r) => r.task === id));
  const rounds = args.rounds ? selection.rounds : [...new Set(records.map((r) => r.round))].sort();
  const s = buildSummary({ runId, plan: buildPlan(tasks, rounds, allIds), manifest, records, status: 'ok', expectRoute: args['expect-route'] ?? null });
  const out = writeSummary(s);
  log(`summary written: ${out.json}\n              ${out.md}`);
  printSummaryBrief(s, log);
  return EXIT.OK;
}

// "latest" = newest ledger that actually holds task-run records (a dry-run skeleton has none).
const resolveRunId = (id) => {
  if (id !== 'latest') return id;
  const dirs = readdirSync(LEDGER_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
    .filter((name) => readdirSync(join(LEDGER_DIR, name)).some((f) => RECORD_RE.test(f)));
  if (!dirs.length) throw new Error(`no ledger with records under ${LEDGER_DIR}`);
  return dirs.at(-1);
};

const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || cmd === '-h' || cmd === '--help') { console.log(USAGE); process.exitCode = cmd ? EXIT.OK : EXIT.ERROR; }
else {
  try {
    const args = parseArgs(rest);
    if (args._.length) throw new Error(`unexpected argument(s): ${args._.join(' ')}`);
    const runId = resolveRunId(args['run-id'] ?? defaultRunId());
    if (!RUN_ID_RE.test(runId)) throw new Error(`--run-id must match ${RUN_ID_RE} (got "${runId}")`);
    const manifest = cmd === 'setup' ? null : loadManifest();
    const selection = manifest ? parseSelection(args, manifest) : null;
    let code;
    if (cmd === 'setup') code = await cmdSetup(args, console.log);
    else if (cmd === 'plan') code = cmdPlan(args, manifest, runId, selection, console.log);
    else if (cmd === 'run') code = await runLive({ runId, selection, manifest, dryRun: !!args['dry-run'], expectRoute: args['expect-route'] ?? null });
    else if (cmd === 'route') { const r = currentDefaultRoute(); console.log(JSON.stringify({ settingsDefault: routeId(r), expectRoute: args['expect-route'] ?? null, matches: !!r && !!args['expect-route'] && routeId(r) === args['expect-route'] })); code = r ? EXIT.OK : EXIT.ERROR; }
    else if (cmd === 'summary') code = cmdSummary(args, manifest, runId, selection, console.log);
    else throw new Error(`unknown command "${cmd}"\n${USAGE}`);
    process.exitCode = code;
  } catch (e) { console.error(`live: ${e.message}`); process.exitCode = EXIT.ERROR; }
}
