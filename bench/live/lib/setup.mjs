// Profile setup, idempotent. On rc.7 `--dump-config` auto-inits only the shipped profile names
// (web/headless); a custom name must be scaffolded like dsh-app-boot's initProfile does, which is
// what `dsh plugin --profile <name> add` does under the hood. Only bench-a and bench-b are touched.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ARMS, BASE_BUNDLES, DSH_BIN, REPO, WORKBENCH_BUNDLE, WORKBENCH_TGZ, profileDir, profileName } from './config.mjs';
import { dshEnv, pnpm, runProcess, shellLine } from './exec.mjs';

const PATCH_TEMPLATE = '# Your patch layer for this dsh profile, applied after every bundle layer:\n# a top-level YAML array of loader patch entries (id-targeted config\n# overrides, disables, and insert lists; `!!js` expressions allowed).\n[]\n';
const WORKSPACE_TEMPLATE = 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n';

// Same three files initProfile writes; existing files are never touched, so re-running is a no-op.
function initProfile(dir, bundles) {
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, 'package.json');
  if (!existsSync(manifest)) writeFileSync(manifest, JSON.stringify({ name: `dsh-profile-${basename(dir)}`, private: true, dependencies: {}, dsh: { profile: { bundles } } }, null, 2) + '\n');
  for (const [name, content] of [['cordis.patch.yml', PATCH_TEMPLATE], ['pnpm-workspace.yaml', WORKSPACE_TEMPLATE]]) {
    if (!existsSync(join(dir, name))) writeFileSync(join(dir, name), content);
  }
}

function addBundle(dir, name) {
  const file = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8')); // read as UTF-8 (never a BOM-prefixed read)
  pkg.dsh = { ...pkg.dsh, profile: { ...pkg.dsh?.profile, bundles: pkg.dsh?.profile?.bundles ?? [] } };
  if (!pkg.dsh.profile.bundles.includes(name)) pkg.dsh.profile.bundles.push(name);
  writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n'); // Node writes UTF-8 without BOM
}

export async function setupProfiles({ pack = false, log = console.log } = {}) {
  if (!existsSync(DSH_BIN)) throw new Error(`dsh CLI not found at ${DSH_BIN}`);
  if (pack) {
    const r = await runProcess(shellLine('npm', ['pack', '--pack-destination', 'dist', '--ignore-scripts']), [], { cwd: REPO, env: dshEnv(), shell: true, timeoutMs: 120_000 });
    if (r.code !== 0) throw new Error(`npm pack failed: ${r.stderr.slice(-600)}`);
  }
  if (!existsSync(WORKBENCH_TGZ)) throw new Error(`missing ${WORKBENCH_TGZ} — build it first: npm pack --pack-destination dist`);
  const tgz = WORKBENCH_TGZ.replace(/\\/g, '/');
  for (const arm of ARMS) {
    const dir = profileDir(arm);
    initProfile(dir, BASE_BUNDLES);
    if (arm === 'B') {
      // pnpm treats a re-packed tarball with the same file: spec as up to date, hence remove first.
      await pnpm(['remove', WORKBENCH_BUNDLE], dir); // errors ignored: not installed yet is fine
      const add = await pnpm(['add', '--ignore-scripts', tgz], dir);
      if (add.code !== 0) throw new Error(`pnpm add failed in ${dir} (exit ${add.code}): ${add.stderr.slice(-800)}`);
      addBundle(dir, WORKBENCH_BUNDLE);
    }
    log(`setup: ${profileName(arm)} -> ${dir} [bundles: ${JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dsh.profile.bundles.join(', ')}]`);
  }
  return verifySetup();
}

export const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const workbenchRowRe = (bundle) => new RegExp(`^\\s*-?\\s*id: ${escapeRe(bundle)}\\s*$`, 'm');
export const WORKBENCH_ROW_RE = workbenchRowRe(WORKBENCH_BUNDLE);
export const countRows = (dump) => (dump.match(/^\s*-?\s*id:/gm) ?? []).length;

// --dump-config makes no model call. The dump may echo config; only row ids and counts are kept.
export async function verifySetup() {
  const out = { ok: true, arms: {} };
  for (const arm of ARMS) {
    const r = await runProcess('node', [DSH_BIN, '--profile', profileName(arm), '--dump-config'], { cwd: REPO, env: dshEnv(), timeoutMs: 120_000 });
    const hasWorkbenchRow = WORKBENCH_ROW_RE.test(r.stdout); // e.g. /^\s*-?\s*id: dsh-workbench-context\s*$/m
    const expected = arm === 'B';
    const ok = r.code === 0 && hasWorkbenchRow === expected;
    out.arms[arm] = { profile: profileName(arm), dir: profileDir(arm), exitCode: r.code, rows: r.code === 0 ? countRows(r.stdout) : null, hasWorkbenchRow, expectedWorkbenchRow: expected, ok, error: ok ? null : (r.stderr.trim() || r.stdout.trim()).slice(-600) };
    out.ok &&= ok;
  }
  return out;
}

export const describeSetup = (v) => ARMS.map((a) => `  ${v.arms[a].profile.padEnd(8)} exit=${v.arms[a].exitCode} rows=${v.arms[a].rows ?? '-'} ${WORKBENCH_BUNDLE} row=${v.arms[a].hasWorkbenchRow} (expected ${v.arms[a].expectedWorkbenchRow}) -> ${v.arms[a].ok ? 'OK' : 'FAIL'}`).join('\n');
