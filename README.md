# DSH Workbench Context

Give a coding agent the definition, the callers and the tests behind a symbol — inside a file budget.

An independent, opt-in plugin for [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) that answers one question well: *what do I need to read before I change this?* Static analysis only — no model call of its own, no network, no shell, and nothing is written to your workspace.

[Install](docs/install.md) · [Compatibility and limits](docs/compatibility.md) · [Benchmark](docs/benchmark.md) · [Security](SECURITY.md)

## Which `canOrder` decides whether checkout accepts a payment?

`examples/checkout` is a small ESM project with two definitions of `canOrder`: the live rule in `shop/policy.js`, and an archived copy that ignores payment. Checkout reaches the live rule through a re-export and calls it under the alias `permitted`.

```sh
node scripts/demo.mjs
```

```text
workbench_context  symbol canOrder  anchor app/checkout.js  intent change
budget  up to 4 files / 4000 bytes
definition  shop/policy.js:1-3  function, exported  (confidence: ambiguous)
test        shop/policy.test.js:4-8  test imports canOrder from shop/policy.js and uses it at line 6  [score 760]
caller      app/checkout.js:2-6  imports canOrder as permitted from shop/index.js and uses it at line 4  [score 695]
importer    shop/index.js:1  re-exports canOrder from shop/policy.js  [score 500]

same-name declarations not reached from the anchor (excluded on purpose):
  archive/policy.js:1  function canOrder  declaration with the same name in another file

tests found by the selector  shop/policy.test.js
usage  4 files, 569 of 4000 bytes, ~143 tokens (approx)  partial false
```

That is the shipped selector (`lib/indexer.mjs` and `lib/selector.mjs`) on that example — not a mock and not a recording. The demo asserts the expected answer independently of the selector's scores and exits non-zero when it changes. Both `examples/checkout` and `scripts/demo.mjs` live in the repository and are not part of the npm package.

**Check the answer yourself.** Literal text search tells a different story:

```sh
git grep -n canOrder -- examples/checkout
node --test examples/checkout/test/checkout.test.js
```

```text
examples/checkout/app/checkout.js:1:import { canOrder as permitted } from "../shop/index.js"
examples/checkout/archive/policy.js:1:export function canOrder(cart) {
examples/checkout/notes/history.js:1:// The old canOrder rule accepted carts before payment was approved.
examples/checkout/shop/index.js:1:export { canOrder } from "./policy.js"
examples/checkout/shop/policy.js:1:export function canOrder(cart) {
examples/checkout/shop/policy.test.js:3:import { canOrder } from "./policy.js"
examples/checkout/shop/policy.test.js:5:test("canOrder requires an item and an approved payment", () => {
examples/checkout/shop/policy.test.js:6:  assert.equal(canOrder({ items: ["book"], payment: "approved" }), true)
examples/checkout/shop/policy.test.js:7:  assert.equal(canOrder({ items: ["book"], payment: "pending" }), false)
examples/checkout/shop/policy.test.js:8:  assert.equal(canOrder({ items: [], payment: "approved" }), false)
```

Ten matching lines: both definitions, the re-export, the test and a historical comment. The search stops at the import line — the call that decides the outcome, on line 4 of `app/checkout.js`, spells `permitted` and never appears — and the archive decoy appears with the same weight as the live rule. A search hit is not a reachability answer. Text search is not incapable of tracing code; it simply cannot tell you which of these definitions a call reaches, which is what you need before editing.

## Use it in DSH

Build a tarball and install it into a profile. The package is not published to npm yet; this sequence was tested on DSH 0.1.0-rc.7 in an isolated `DSH_HOME`:

```sh
npm pack --pack-destination dist
dsh plugin --profile headless add ./dist/dsh-workbench-context-0.1.0.tgz
```

Register the bundle, verify the composed profile and remove it again — every step with its expected output is in [docs/install.md](docs/install.md). Then ask the agent:

> Use `workbench_context` to trace `canOrder` from `app/checkout.js`. Show the definition, the caller and any related tests in at most four files, and tell me what you could not resolve. Do not edit anything.

A suggested test command is advice, not a result: the plugin does not run it for you.

## How it works

The indexer scans a bounded slice of the workspace (directory, file, size and time caps), resolves imports and re-exports, and records where each declaration lives. The selector ranks the definition, callers, re-exporters and related tests against your anchor and symbol, then fills the file and byte budget in rank order — so a file discovered late can still rank first, and whatever does not fit is reported as omitted rather than silently dropped.

`.env` files, key and credential files, secret directories, `node_modules` and build output are never read, and only relative paths inside the workspace are accepted.

Limits are real. Dynamic imports and runtime wiring are invisible to static analysis; a file past the scan cap may be missing entirely; a file that only mentions the name in a comment or a string is not reported as a caller. Treat callers as leads to verify. See [compatibility and limits](docs/compatibility.md).

## Evaluate it

```sh
npm test                   # 50 tests: unit, boundary, host, packaging and the example
node bench/offline.mjs     # deterministic offline benchmark; read-only unless --write
```

The [offline benchmark](docs/benchmark.md) measures retrieval on generated TypeScript, Python and Go projects with known target files and reports misses, decoys and budget use. It does not measure whether a model chooses the tool or fixes more bugs. The live model trial protocol is in the repository (`bench/live/PROTOCOL.md`) and has not been run; no live result is claimed here.

## Contribute

A missed caller is the most useful report: share the minimal import shape, the definition you expected and the result you got, with credentials and private code removed. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

[License](LICENSE) · Independent community project. DeepSeek does not maintain or endorse this plugin.
