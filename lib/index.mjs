// dsh-workbench — opt-in DSH plugin bundle entry (one tool: workbench_context).
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createTool } from './tool.mjs';
import { renderResult } from './render.mjs';

const name = 'dsh-workbench';
const inject = ['tools', 'fs'];

const Config = z.object({
  enabled: z.boolean().default(true),
  useLsp: z.boolean().default(true),
  maxFiles: z.number().default(8),
  maxBytes: z.number().default(6000),
  maxElapsedMs: z.number().default(4000),
  timeoutMs: z.number().default(20000),
  includeMentions: z.boolean().default(false),
});

function apply(ctx, config) {
  if (config.enabled === false) return () => {};
  const dispose = ctx.tools.register(createTool(defineTool, ctx, config));
  return typeof dispose === 'function' ? dispose : () => {};
}

export { Config, apply, inject, name, renderResult };
