import { DEFAULT_LIMITS } from '../lib/indexer.mjs';

// Two packages export a function with the same name. The requested one is owned by a file
// that is traversed LATE (packages/zeta/...); early-traversed files only mention it.
export function shopTree() {
  return {
    'package.json': JSON.stringify({ name: '@shop/root', private: true, workspaces: ['packages/*'], devDependencies: { typescript: '5.6.3' }, scripts: { test: 'node --test "packages/*/src/**/*.test.ts"' } }),
    '.env': 'SHOPIFY_TOKEN=not-a-real-secret',
    'packages/aaa/package.json': JSON.stringify({ name: '@shop/aaa', main: 'src/index.ts' }),
    'packages/aaa/src/index.ts': "export { canOrderTotal } from './distractor';",
    'packages/aaa/src/distractor.ts': "// TODO: canOrder should be reused here one day, see also packages/zeta\nexport function canOrderTotal(c) { return 1; }",
    'packages/beta/package.json': JSON.stringify({ name: '@shop/beta', scripts: { test: 'node --test' } }),
    'packages/beta/src/checkout.ts': "import { canOrder as validateOrder } from '@shop/zeta';\nexport function checkout(cart) {\n  if (!validateOrder(cart)) throw new Error('rejected');\n  return charge(cart);\n}\nfunction charge(c) { return c.total; }",
    'packages/beta/src/checkout.test.ts': "import { test } from 'node:test';\nimport { checkout } from './checkout.ts';\nimport { canOrder as validateOrder } from '@shop/zeta';\ntest('rejects empty', () => { assert(!validateOrder({})); });",
    'packages/gamma/src/other.ts': 'export function canOrder(items) { return items.length > 0; }',
    'packages/gamma/src/other.test.ts': "import { canOrder } from './other.ts';\ntest('gamma', () => { assert(canOrder([1])); });",
    'packages/zeta/package.json': JSON.stringify({ name: '@shop/zeta', main: 'src/index.ts' }),
    'packages/zeta/src/index.ts': "export { canOrder } from './rules/deep/owner';",
    'packages/zeta/src/rules/deep/owner.ts': "export interface Cart { items: string[]; total: number; }\n/** True when the cart may be ordered. */\nexport function canOrder(cart: Cart): boolean {\n  if (!cart || cart.items.length === 0) return false;\n  return cart.total >= 0;\n}",
    'packages/zeta/src/rules/deep/owner.test.ts': "import { test } from 'node:test';\nimport { canOrder } from './owner.ts';\ntest('empty cart', () => { assert.equal(canOrder({ items: [], total: 0 }), false); });",
    'packages/uni/src/module with ünicode.ts': "export function canOrder(cart) { return true; }",
    'dist/gen.ts': 'export const canOrder = 1;',
    'node_modules/dep/index.ts': 'export function canOrder() {}',
    'packages/beta/src/huge.ts': 'export const X = 1; // ' + 'x'.repeat(DEFAULT_LIMITS.maxFileSize + 10),
  };
}

export const OWNER = 'packages/zeta/src/rules/deep/owner.ts';
