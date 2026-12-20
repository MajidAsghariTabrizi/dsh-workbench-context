import test from 'node:test';
import assert from 'node:assert/strict';
import { Context, Service } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit';
import { defineTool } from '@deepseek-ai/dsh-tools';
import * as plugin from '../lib/index.mjs';
import { createTool } from '../lib/tool.mjs';
import { shopTree } from './fixtures.mjs';
import { memFs } from './memfs.mjs';

const CWD = 'W:/ws';
const join = (a, b) => (a ? a + '/' + b : b);
// A cordis Service standing in for the host FileSystem, backed by the in-memory tree.
class MemFs extends Service {
  constructor(ctx, tree) { super(ctx, 'fs'); this.mem = memFs(tree); }
  async resolve(path, opts) { const abs = /^[A-Za-z]:|^\//.test(path) ? path : join(opts?.cwd ?? CWD, path); return { targetKey: 'k:' + abs, displayPath: abs, path: abs }; }
  processPath(t) { return t.path; }
  async contains(parent, child) { return child.path === parent.path || child.path.startsWith(parent.path + '/'); }
  rel(t) { return t.path === CWD ? '' : t.path.startsWith(CWD + '/') ? t.path.slice(CWD.length + 1) : null; }
  async listDir(target) {
    const rel = this.rel(target); if (rel === null) throw Object.assign(new Error('outside workspace'), { code: 'FS_PERMISSION_DENIED' });
    const out = [];
    for (const e of await this.mem.listDir(rel)) out.push({ name: e.name, type: e.type === 'dir' ? 'directory' : e.type, target: await this.resolve(join(rel, e.name)), size: e.size });
    return out;
  }
  async lstat(path) { return { version: 'v1', type: 'directory' }; }
  async stat() { return { version: 'v1', type: 'file' }; }
  async readBytes(target, _signal, maxBytes) { const rel = this.rel(target); return this.mem.readFileBytes(rel, maxBytes); }
}

async function host(tree, config = {}, { load = true } = {}) {
  const ctx = new Context();
  await mountAgentLoopTestDependencies(ctx);
  ctx.plugin(MemFs, tree);
  if (load) await ctx.plugin(plugin, { enabled: true, useLsp: false, ...config });
  await ctx.start?.();
  const agent = { session: { header: { cwd: CWD } } };
  const sig = () => new AbortController().signal;
  const run = async (args) => { const res = await ctx.tools.execute({ callId: 'call-1', name: 'workbench_context', arguments: args, agent, signal: sig() }); return res.output ?? res.value ?? res.result ?? res; };
  const raw = (args) => ctx.tools.execute({ callId: 'call-2', name: 'workbench_context', arguments: args, agent, signal: sig() });
  return { ctx, run, raw, agent };
}

test('host contract: the plugin registers workbench_context through the real ToolRuntime and the registry accepts the output', async () => {
  const { ctx, run, raw } = await host(shopTree());
  const def = ctx.tools.get('workbench_context');
  assert.ok(def, 'tool registered');
  const schema = ctx.tools.schemas().find((s) => s.name === 'workbench_context');
  assert.ok(schema, 'model-facing schema present');
  const res = await raw({ anchor: 'packages/beta/src/checkout.ts', symbol: 'canOrder' });
  const value = val(res);
  const text = (res.content ?? res.presentation ?? res.parts ?? []).map((c) => c.text ?? '').join('');
  assert.ok(text.length > 50, 'rendered text present; result keys=' + Object.keys(res).join(','));
  assert.equal(value.ok, true, JSON.stringify(res).slice(0, 400));
  assert.equal(value.definition.path, 'packages/zeta/src/rules/deep/owner.ts');
  assert.deepEqual(value.aliases, ['validateOrder']);
  assert.equal(value.semantic.available, false);
  assert.match(text, /workbench_context canOrder/);
});

test('host contract: invalid limits, missing workspace and escaping anchors return structured errors through the runtime', async () => {
  const { raw } = await host(shopTree());
  assert.equal(val(await raw({ symbol: 'canOrder', maxFiles: -1 })).error.code, 'INVALID_LIMITS');
  assert.equal(val(await raw({ anchor: '../x.ts' })).error.code, 'INVALID_ARGS');
  assert.equal(val(await raw({})).error.code, 'INVALID_ARGS');
  const { ctx } = await host(shopTree());
  const noWs = await ctx.tools.execute({ callId: 'c', name: 'workbench_context', arguments: { symbol: 'canOrder' }, agent: {}, signal: new AbortController().signal });
  assert.equal(val(noWs).error.code, 'WORKSPACE_REQUIRED');
});

test('host contract: duplicate registration is rejected and the disposer returned by apply() unregisters the tool', async () => {
  const { ctx } = await host(shopTree(), {}, { load: false });
  assert.equal(ctx.tools.get('workbench_context'), undefined);
  const dispose = plugin.apply(ctx, { enabled: true, timeoutMs: 1000 });
  assert.equal(typeof dispose, 'function');
  assert.ok(ctx.tools.get('workbench_context'), 'registered by apply()');
  assert.throws(() => plugin.apply(ctx, { enabled: true }), /already registered/, 'a second registration must fail loudly');
  dispose();
  assert.equal(ctx.tools.get('workbench_context'), undefined, 'unregistered after dispose()');
});

const val = (res) => res?.output ?? res?.value ?? res?.result ?? (res && 'ok' in res ? res : res?.data ?? res);