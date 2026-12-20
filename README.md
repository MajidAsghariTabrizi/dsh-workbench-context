# DSH Workbench Context

Give a coding agent the definition, the callers and the tests behind a symbol — inside a file budget.

An independent, opt-in plugin for [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) that answers one question well: *what do I need to read before I change this?* Static analysis only — no model call of its own, no network, no shell command, and nothing written to your workspace.

[Install](docs/install.md) · [Compatibility and limits](docs/compatibility.md) · [Benchmark](docs/benchmark.md) · [Security](SECURITY.md)

## Try it: which `canOrder` decides whether checkout accepts a payment?

Everything ships in this repository. Clone it and run the demo — Node 22 or newer, no install step, no dependencies, no credentials:

```sh
git clone https://github.com/MajidAsghariTabrizi/dsh-workbench-context.git
cd dsh-workbench-context
node scripts/demo.mjs
```

**The answer.** `examples/checkout` has three declarations named `canOrder`. The one the anchor reaches is **`shop/policy.js:1`**: it is reached through the re-export in `shop/index.js:1`, and the call that actually decides the outcome is **`app/checkout.js:4`** — spelled `permitted`, because line 1 imports `canOrder as permitted`. `archive/policy.js:1` is a same-name decoy the anchor cannot reach; it is listed under `shadowed`, never as evidence. The suggested test command is a **plan** (see below) — nothing is executed for you.

<!-- check:checkout-demo:start -->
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
aliases in use  permitted
plan [planned]  node --test shop/policy.test.js  - node:test files that reference the symbol
plan [planned]  grep -rnE "permitted" --include=*.js .  - the symbol is imported under an alias; callers may use only the alias
plan [planned]  verify is a plan until an authorized runner executes the checks

omitted  {"fileLimit":0,"byteLimit":0,"mentions":0,"commentOnly":0,"barrelNoUse":0,"candidateLimit":0,"shadowed":1}
scan  7 files indexed, 4 candidates ranked, 3 import edges considered

test command (manual advice, not a plugin finding)  node --test examples/checkout/test/checkout.test.js


self-check passed: the expected answer is asserted in scripts/demo.mjs, independently of the selector scores.
example  examples/checkout   manual test command  node --test examples/checkout/test/checkout.test.js
```
<!-- check:checkout-demo:end -->

That transcript is the shipped selector (`lib/indexer.mjs` + `lib/selector.mjs`) reading `examples/checkout`, with the assertions written in `scripts/demo.mjs` from the example's source. `npm test` re-runs it and compares the block above (line endings normalized, nothing else — the transcript contains no timings and no machine paths), so it cannot drift silently, in CI or locally. `examples/` and `scripts/` are repository only — they are not in the npm tarball.

**Check it against a text search.** Nothing stops you from verifying the answer with a different tool:

```sh
git grep -n canOrder -- examples/checkout
node --test examples/checkout/test/checkout.test.js
```

<!-- check:checkout-grep:start -->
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
<!-- check:checkout-grep:end -->

Ten matching lines across six files: both live definitions, the re-export, the test and a historical comment. The search is honest about text and blind about reachability — it stops at the import line, so the call site (`app/checkout.js:4`, which spells `permitted`) never appears, and the archive decoy is printed with the same weight as the live rule. Reachability is the part you need before editing; that is the part the selector answers.

## Prove that the answer can change

```sh
node scripts/demo.mjs --compare
```

<!-- check:checkout-compare:start -->
```text
workbench_context  before/after reroute  symbol canOrder  anchor app/checkout.js
budget  up to 4 files / 4000 bytes (identical request both times)
edit    shop/index.js  export { canOrder } from "./policy.js"  ->  export { canOrder } from "../archive/policy.js"

                    before                                  after (rerouted)
definition          shop/policy.js:1-3  function            archive/policy.js:1-3  function
call site           app/checkout.js:2  via alias permitted  app/checkout.js:2  via alias permitted
re-export           shop/index.js:1                         shop/index.js:1
tests found         shop/policy.test.js                     none
excluded same-name  archive/policy.js:1                     shop/policy.js:1
omitted             shadowed 1                              shadowed 1
usage               4 files, 569 bytes                      3 files, 249 bytes

behavior check  node --test test/checkout.test.js
  exit           exit 0  (3 checks, 0 failed)  exit 1  (3 checks, 1 failed)
  failing check  none                          blocks a cart that has not been paid for

compare passed: one import changed the definition, the call site stayed put, and the behavior flipped.
```
<!-- check:checkout-compare:end -->

One line changes: `shop/index.js` re-exports from `../archive/policy.js` instead of `./policy.js`. The same request (same anchor, symbol, budget) is then answered again:

- the selector follows the new import and returns `archive/policy.js:1` as the definition, while the rule that is no longer imported moves into `shadowed`;
- the call site does not move — the text did not change — so a reader who only greps still sees `permitted` on line 4;
- the selector's own test advice changes from `shop/policy.test.js` to none, because that test still imports the old rule directly;
- the example's behavior check (`node --test test/checkout.test.js` in two disposable copies) goes from exit 0 to exit 1: *blocks a cart that has not been paid for* fails.

The reroute is applied **in memory** for the selection and to **disposable copies** for the behavior check. The repository is not edited, and the plugin never executes repository code — this demo does, on copies, by design. The comparison asserts the expected before/after pair and exits non-zero when it regresses, so it runs as a CI gate, not as a screenshot.

## A second example, in Python

```sh
node scripts/demo.mjs --example subscriptions
```

<!-- check:subscriptions-demo:start -->
```text
workbench_context  symbol can_access  anchor app/access.py  intent change
budget  up to 4 files / 4000 bytes
definition  subscriptions/policy.py:1-2  python-def, exported  (confidence: ambiguous)
test        subscriptions/test_policy.py:3-7  test imports can_access from subscriptions/policy.py and uses it at line 5  [score 760]
caller      app/access.py:3-6  imports can_access as permitted from subscriptions/__init__.py and uses it at line 5  [score 695]
importer    subscriptions/__init__.py:1  re-exports can_access from subscriptions/policy.py  [score 500]

same-name declarations not reached from the anchor (excluded on purpose):
  archive/policy.py:1  python-def can_access  declaration with the same name in another file
  subscriptions/legacy.py:1  python-def can_access  declaration with the same name in another file

tests found by the selector  subscriptions/test_policy.py
usage  4 files, 564 of 4000 bytes, ~141 tokens (approx)  partial false
aliases in use  permitted
plan [planned]  python -m pytest subscriptions/test_policy.py  - Python tests that reference the symbol
plan [planned]  grep -rnE "permitted" --include=*.py .  - the symbol is imported under an alias; callers may use only the alias
plan [planned]  verify is a plan until an authorized runner executes the checks

omitted  {"fileLimit":0,"byteLimit":0,"mentions":0,"commentOnly":0,"barrelNoUse":0,"candidateLimit":0,"shadowed":2}
scan  8 files indexed, 4 candidates ranked, 3 import edges considered

test command (manual advice, not a plugin finding)  python -m tests.test_access   # from examples/subscriptions


self-check passed: the expected answer is asserted in scripts/demo.mjs, independently of the selector scores.
example  examples/subscriptions   manual test command  python -m tests.test_access   # from examples/subscriptions
```
<!-- check:subscriptions-demo:end -->

The answer: `subscriptions/policy.py:1` is the rule the anchor reaches; `app/access.py:5` is the call, again under the alias `permitted`; the package `__init__.py` is the re-export (`importer`, not a caller); the archived decoy `archive/policy.py:1` and the unused `subscriptions/legacy.py:1` are disclosed as shadowed and not returned. `node scripts/demo.mjs --example subscriptions --compare` reroutes `from .policy import can_access` to `from .legacy import can_access` and shows the same flip; the behavior check there is `python -m tests.test_access` from `examples/subscriptions` (it is skipped, with a printed notice, on a machine without a Python interpreter).

`--root <dir>` runs an example from a **copy** — that is the only thing it is for (an edited copy, a scratch experiment). It is a demo flag, not a general CLI: the plugin itself accepts no path argument and only ever reads the workspace it is given.

## What the output means

| Field | Meaning |
|---|---|
| `definition` | the declaration the anchor actually reaches, with path and line range |
| `caller` | a file that imports the symbol (directly, through a re-export, or under an alias) **and uses it**; the reason names the call line, not the import line |
| `importer` | a re-export barrel: it passes the symbol on, so it is reported as an importer rather than a caller |
| `test` | a test file that reaches the same declaration (or a same-package test that references it) |
| `shadowed` | same-name declarations the anchor does **not** reach; shown so you can see what was excluded and why |
| `omitted` | counters for whatever did not fit the file or byte budget; nothing is dropped silently |
| `confidence: ambiguous` | more than one declaration with the symbol name exists in the index — the reachability path picked one, and the others are in `shadowed` |
| `plan [planned] ...` | a suggested command; the plugin **plans**, it never executes. `verify` is likewise a plan until an authorized runner runs it |
| `partial` / `warnings` | the scan hit a cap, or something could not be resolved; the reason is listed |

## Use it in DSH

The package is not on npm yet. Pack it, add it to a profile, register the bundle — [docs/install.md](docs/install.md) walks the whole sequence with the expected output at every step, and calls it done only after a clean-clone rehearsal:

```sh
npm pack --pack-destination dist
dsh plugin --profile headless add ./dist/dsh-workbench-context-0.1.0.tgz
```

Then a request in this shape (the tool takes the same fields):

```json
{"anchor":"app/checkout.js","symbol":"canOrder","intent":"change","maxFiles":4,"maxBytes":4000}
```

or, in words:

> Use `workbench_context` to trace `canOrder` from `app/checkout.js`. Show the definition, the caller and any related tests in at most four files, and tell me what you could not resolve. Do not edit anything.

The tool is read-only by construction: `.env` files, key and credential files, secret directories, `node_modules` and build output are never read; only relative paths inside the workspace are accepted; and a language server is optional (with no LSP mounted the tool reports `LSP_NOT_MOUNTED` and answers from static analysis).

## How it works

The indexer walks a bounded slice of the workspace (directory, file, size and time caps), resolves imports and re-exports per language, and records where each declaration lives. The selector ranks the definition, callers, re-exporters and related tests against your anchor and symbol, then fills the file and byte budget in rank order — so a file found late can still rank first, and what does not fit is reported as omitted. TypeScript/JavaScript, Python and Go are parsed as code; other languages are indexed as plain text mentions.

Limits are real and stated: dynamic imports and runtime wiring are invisible to static analysis; a file past a scan cap may be missing entirely; a comment or a string that mentions the name is never a caller; a byte cap can truncate the evidence set. Treat callers as leads and verify. See [compatibility and limits](docs/compatibility.md).

## Evaluate it

```sh
npm test                   # unit, boundary, host-contract, packaging and both examples
node bench/offline.mjs     # deterministic offline benchmark; read-only unless --write
```

Current counts and measured numbers live in [docs/benchmark.md](docs/benchmark.md) rather than in this paragraph, so they cannot go stale here. The benchmark requires the selector to find the planted definition and callers in generated TypeScript, Python and Go workspaces, within budget, without disclosing a decoy. It does **not** measure whether a model chooses the tool or fixes more bugs: the live trial protocol is in `bench/live/PROTOCOL.md` and has not been run; no live result is claimed anywhere in this repository.

## Contribute

A missed caller is the most useful report: share the minimal import shape, the definition you expected and the result you got, with credentials and private code removed. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

[License](LICENSE) · Independent community project. DeepSeek does not maintain or endorse this plugin.
