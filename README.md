# DSH Workbench Context

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](package.json)
[![Runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)](package.json)
![Model calls](https://img.shields.io/badge/model%20calls-0-informational)

**Which four files would you give a coding agent before it changes checkout?**

DSH Workbench Context is an independent plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Its read-only `workbench_context` tool traces a symbol through imports, aliases and re-exports, then fits the definition, callers and related tests into a file and byte budget. No model calls or network access in the selector.

### A one-line puzzle you can solve on GitHub

In this example, [checkout calls `permitted(cart)`](examples/checkout/app/checkout.js#L4). Two files define `canOrder`. A cart holds one book and payment is pending. Someone changes one line in [the re-export](examples/checkout/shop/index.js#L1).

```diff
-export { canOrder } from "./policy.js"
+export { canOrder } from "../archive/policy.js"
```

**Does the cart get through?** [Check the first rule](examples/checkout/shop/policy.js#L2) · [Check the second](examples/checkout/archive/policy.js#L2)

<details>
<summary>Reveal the answer and see the actual comparison</summary>

**Yes.** The archived rule only checks for an item. The call stays on line 4, while the [unpaid-cart test](examples/checkout/test/checkout.test.js#L9-L11) starts failing. The comparison succeeds because it detects exactly that change.

![Offline demo showing the definition move from shop to archive while the caller remains at line 4. One unpaid-cart check fails.](assets/checkout-compare.png)

The selector finds source evidence. The demo script runs the behavior checks separately in a temporary copy.

</details>

Try it locally with **Node.js 22+**. After cloning, the example runs offline without DSH, a model key or a dependency install.

```sh
git clone https://github.com/MajidAsghariTabrizi/dsh-workbench-context.git
cd dsh-workbench-context
node scripts/demo.mjs --compare
```

If this helped you trace a change, **star the repo** to find it again. Did it miss a caller? [Send a tiny public example](https://github.com/MajidAsghariTabrizi/dsh-workbench-context/issues/new?template=bug_report.yml).

[Install in DSH](docs/install.md) · [30-second demo](#30-second-demo) · [How it works](#how-it-works) · [Limits](docs/compatibility.md) · [Benchmark](docs/benchmark.md) · [Security](SECURITY.md)

## The part text search gets wrong

Run a text search for `canOrder` — the rule that decides whether checkout accepts a payment — and you get every line that spells the name: the live rule, a same-name rule in `archive/` that nothing imports, and an old comment, all with equal weight. The search stops at the import line, so the call that actually decides the outcome, spelled `permitted` on line 4 of `app/checkout.js`, is not in the result at all.

| | text search | editor find-references | read the whole tree | `workbench_context` |
|---|---|---|---|---|
| which declaration is reachable | all of them, equal weight | usually resolved, per language server | you infer it | the one the anchor reaches |
| a call behind an alias or re-export | invisible | depends on the server | by reading everything | named, with the call line |
| a same-name decoy | printed like the real one | usually excluded | no signal | listed under `shadowed`, never as evidence |
| fits a token budget | no | no | no | `maxFiles` / `maxBytes`, with `omitted` counters |
| works with no language server | yes | no | yes | yes — the LSP is optional |
| says what it could not resolve | no | no | no | `partial` + the reason |

That table is a description of what the selector does, not a measured benchmark of other tools: no comparison run is claimed here. The measured numbers are [below](#measured-not-claimed).

## 30-second demo

Everything ships in this repository. Node 22 or newer, no install step, no dependencies, no credentials:

```sh
git clone https://github.com/MajidAsghariTabrizi/dsh-workbench-context.git
cd dsh-workbench-context
node scripts/demo.mjs
```

<!-- check:checkout-demo:start -->
```text
workbench_context  symbol canOrder  anchor app/checkout.js  intent change
budget  up to 4 files / 4000 bytes
definition  shop/policy.js:1-3  function, exported  (confidence: ambiguous)
test      shop/policy.test.js:4-8
    test imports canOrder from shop/policy.js and uses it at line 6  [760]
caller    app/checkout.js:2-6
    imports canOrder as permitted from shop/index.js and uses it at line 4  [695]
importer  shop/index.js:1  re-exports canOrder from shop/policy.js  [500]

same-name declarations not reached from the anchor (excluded on purpose):
  archive/policy.js:1  function canOrder  declaration with the same name in another file

tests found by the selector  shop/policy.test.js
usage  4 files, 569 of 4000 bytes, ~143 tokens (approx)  partial false
aliases in use  permitted
plan [planned]  node --test shop/policy.test.js  - node:test files that reference the symbol
plan [planned]  grep -rnE "permitted" --include=*.js .
    - the symbol is imported under an alias; callers may use only the alias
plan [planned]  verify is a plan until an authorized runner executes the checks

omitted  shadowed 1
scan  7 files indexed, 4 candidates ranked, 3 import edges considered

test command (manual advice)  node --test examples/checkout/test/checkout.test.js

self-check passed: the answer is asserted in scripts/demo.mjs, not read from the result.
example  examples/checkout
```
<!-- check:checkout-demo:end -->

**The answer.** `examples/checkout` has two declarations named `canOrder` and one old comment that mentions it. The declaration the anchor reaches is **`shop/policy.js:1`** — through the re-export in `shop/index.js:1` — and the call that decides the outcome is **`app/checkout.js:4`**, spelled `permitted` because line 1 imports `canOrder as permitted`. `archive/policy.js:1` is a same-name decoy the anchor cannot reach; it is disclosed under `shadowed`, never returned as evidence. The `test command` is **advice**: the plugin plans, it never executes. `[760]` is the ranking score for that row, nothing more.

That transcript is the shipped selector (`lib/indexer.mjs` + `lib/selector.mjs`) reading `examples/checkout`, with the assertions written in `scripts/demo.mjs` from the example's own source. `npm test` re-runs it and compares the block above line by line, so it cannot drift silently. `examples/` and `scripts/` are repository only — they are not in the npm tarball.

**Check the answer with another tool.** Nothing stops you:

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

Ten matching lines across six files: both live definitions, the re-export, the test and the historical comment. The search is honest about text and blind about reachability — it stops at the import line, so the call site (`app/checkout.js:4`, spelled `permitted`) never appears, and the archive decoy is printed with the same weight as the live rule. Reachability is the part you need before editing; that is the part the selector answers.

## Prove that the answer can change

```sh
node scripts/demo.mjs --compare
```

<!-- check:checkout-compare:start -->
```text
workbench_context  before/after reroute  symbol canOrder  anchor app/checkout.js
budget  up to 4 files / 4000 bytes (identical request both times)
edit    shop/index.js  export { canOrder } from "./policy.js"
    ->  export { canOrder } from "../archive/policy.js"

                    before                                after (rerouted)
definition          shop/policy.js:1-3  function          archive/policy.js:1-3  function
call site           app/checkout.js:4  (alias permitted)  app/checkout.js:4  (alias permitted)
re-export           shop/index.js:1                       shop/index.js:1
tests found         shop/policy.test.js                   none
excluded same-name  archive/policy.js:1                   shop/policy.js:1
omitted             shadowed 1                            shadowed 1
usage               4 files, 569 bytes                    3 files, 249 bytes

behavior check  node --test test/checkout.test.js
  exit           exit 0  (3 checks, 0 failed)  exit 1  (3 checks, 1 failed)
  failing check  none                          blocks a cart that has not been paid for

compare passed: the definition and the behavior flipped, the call site stayed put.
```
<!-- check:checkout-compare:end -->

One line changes: `shop/index.js` re-exports from `../archive/policy.js` instead of `./policy.js`. The same request — same anchor, symbol and budget — is answered again:

- the selector follows the new import and returns `archive/policy.js:1` as the definition, while the rule that is no longer imported moves into `shadowed`;
- the call site does not move (the text did not change), so a reader who only greps still sees `permitted` on line 4;
- the test advice changes from `shop/policy.test.js` to none, because that test still imports the rule it was written against;
- the behavior check (`node --test test/checkout.test.js` in two disposable copies) goes from exit 0 to exit 1: *blocks a cart that has not been paid for* fails.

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
test      subscriptions/test_policy.py:3-7
    test imports can_access from subscriptions/policy.py and uses it at line 5  [760]
caller    app/access.py:3-6
    imports can_access as permitted from subscriptions/__init__.py and uses it at line 5  [695]
importer  subscriptions/__init__.py:1  re-exports can_access from subscriptions/policy.py  [500]

same-name declarations not reached from the anchor (excluded on purpose):
  archive/policy.py:1  python-def can_access  declaration with the same name in another file
  subscriptions/legacy.py:1  python-def can_access
    declaration with the same name in another file

tests found by the selector  subscriptions/test_policy.py
usage  4 files, 564 of 4000 bytes, ~141 tokens (approx)  partial false
aliases in use  permitted
plan [planned]  python -m pytest subscriptions/test_policy.py
    - Python tests that reference the symbol
plan [planned]  grep -rnE "permitted" --include=*.py .
    - the symbol is imported under an alias; callers may use only the alias
plan [planned]  verify is a plan until an authorized runner executes the checks

omitted  shadowed 2
scan  8 files indexed, 4 candidates ranked, 3 import edges considered

test command (manual advice)  python -m tests.test_access   # from examples/subscriptions

self-check passed: the answer is asserted in scripts/demo.mjs, not read from the result.
example  examples/subscriptions
```
<!-- check:subscriptions-demo:end -->

`subscriptions/policy.py:1` is the rule the anchor reaches; `app/access.py:5` is the call, again under the alias `permitted`; the package `__init__.py` is the re-export, reported as `importer` rather than `caller`; the archived decoy `archive/policy.py:1` and the unused `subscriptions/legacy.py:1` are disclosed as shadowed and not returned.

`node scripts/demo.mjs --example subscriptions --compare` reroutes `from .policy import can_access` to `from .legacy import can_access` and shows the same flip on the same request: the definition moves to `subscriptions/legacy.py:1`, the call-site row does not move (`app/access.py:5` before and after), and the behavior check (`python -m tests.test_access` from `examples/subscriptions`) goes from exit 0 to exit 1. On a machine with no Python interpreter that behavior check is skipped with a printed notice and the selection assertions still run — CI prints which case applies.

`--root <dir>` runs an example from a **copy** — that is the only thing it is for (an edited copy, a scratch experiment). It is a demo flag, not a general CLI: the plugin itself accepts no path argument and only ever reads the workspace it is given.

## Reading the output

| Field | Meaning |
|---|---|
| `definition` | the declaration the anchor actually reaches, with path and line range |
| `caller` | a file that imports the symbol (directly, through a re-export, or under an alias) **and uses it**; the reason names the call line, not the import line |
| `importer` | a re-export barrel: it passes the symbol on, so it is reported as an importer rather than a caller |
| `test` | a test file that reaches the same declaration (or a same-package test that references it) |
| `shadowed` | same-name declarations the anchor does **not** reach, shown so you can see what was excluded and why |
| `[760]` | the ranking score of that row; rows are printed in rank order |
| `omitted` | counters for whatever did not fit the file or byte budget — nothing is dropped silently |
| `confidence: ambiguous` | more than one declaration with the symbol name exists in the index; reachability picked one, the others are in `shadowed` |
| `plan [planned] ...` | a suggested command; the plugin **plans**, it never executes. `verify` is likewise a plan until an authorized runner runs it |
| `partial` / `warnings` | the scan hit a cap, or something could not be resolved; the reason is listed |

Every demo transcript line is generated inside 96 columns, so it pastes into a terminal or an issue without wrapping, and a test enforces that width. The `git grep` excerpt above is real search output, so it stays as wide as the source lines are.

## What it guarantees

- **Read-only.** The tool has no write path. `.env` files, key and credential files, secret directories, `node_modules` and build output are never read; only relative paths inside the workspace are accepted.
- **No model call, no network, no shell.** The plugin plans commands and returns them; it never runs one. Running the suggested test command is your decision, in your terminal.
- **Bounded.** `maxFiles`, `maxBytes`, `maxExcerptLines`, `maxCandidates` and scan caps; what does not fit is counted in `omitted` with the reason in `partial`/`warnings`.
- **Deterministic.** Same request, same answer — no timings, no ordering by clock, no randomness. A test asserts the transcript carries no wall-clock value.
- **Offline.** No telemetry, no phone-home, no benchmark call to an API.

## Measured, not claimed

Current counts and methodology live in [docs/benchmark.md](docs/benchmark.md); the numbers below are rendered from the committed report (`bench/results/offline.json`) and drift-checked by `npm test` like the transcripts.

<!-- check:bench-table:start -->
```text
selector                     recall  distractors  files  bytes
simulated scan, everything   1.000   1.233        6.97   917.27
simulated scan, 8 files      0.166   0.267        1.53   195.07
workbench_context (shipped)  1.000   0.000        5.57   627.27

gates  gold 30/30 · broken 30/30 · unseen 12/12 · caps 150/150
```
<!-- check:bench-table:end -->

Recall is the share of the required files the selector returned; distractors are the decoys it disclosed as evidence per query; files and bytes are means per answer. The two scan rows are a **simulation of scan order** (`bench/legacy.mjs`), not a competitor and not legacy code. The benchmark does **not** measure whether a model chooses the tool or fixes more bugs: the live trial protocol is in `bench/live/PROTOCOL.md` and has not been run — no live result is claimed anywhere in this repository.

## Use it in DSH

The package is not on npm yet. Pack it, add it to a profile, register the bundle — [docs/install.md](docs/install.md) walks the whole sequence with the expected output at every step, and calls it done only after a clean-clone rehearsal:

```sh
npm pack --pack-destination dist
dsh plugin --profile headless add ./dist/dsh-workbench-context-0.1.0.tgz
```

Then a request in this shape (the tool accepts the same fields):

```json
{"anchor":"app/checkout.js","symbol":"canOrder","intent":"change","maxFiles":4,"maxBytes":4000}
```

or, in words:

> Use `workbench_context` to trace `canOrder` from `app/checkout.js`. Show the definition, the caller and any related tests in at most four files, and tell me what you could not resolve. Do not edit anything.

## How it works

```mermaid
flowchart LR
  Q["anchor + symbol"] --> I["index a bounded slice<br/>dir, file, size and time caps"]
  I --> R["resolve imports,<br/>re-exports and aliases"]
  R --> S["rank definition,<br/>callers, importers, tests"]
  S --> B["fill maxFiles / maxBytes<br/>in rank order"]
  B --> A["answer + plan<br/>nothing run, nothing written"]
```

The indexer walks a bounded slice of the workspace (directory, file, size and time caps), resolves imports and re-exports per language, and records where each declaration lives. The selector ranks the definition, callers, re-exporters and related tests against your anchor and symbol, then fills the file and byte budget in rank order — so a file found late can still rank first, and what does not fit is reported as omitted. TypeScript/JavaScript, Python and Go are parsed as code; other languages are indexed as plain-text mentions.

Limits are real and stated: dynamic imports and runtime wiring are invisible to static analysis; a file past a scan cap may be missing entirely; a comment or a string that mentions the name is never a caller; a byte cap can truncate the evidence set. Treat callers as leads and verify. See [compatibility and limits](docs/compatibility.md).

## FAQ

**Does it run my tests?** No. It returns a plan. `verify` stays a plan until an authorized runner executes it.

**Does it send my code anywhere?** No network, no model call, no telemetry. The only I/O is the bounded read of the workspace you point it at.

**Do I need a language server?** No. With no LSP mounted the tool reports `LSP_NOT_MOUNTED` and answers from static analysis; the LSP path only adds resolution detail when a host provides one.

**Which languages?** TypeScript/JavaScript, Python and Go are parsed as code. Other files are indexed as plain-text mentions, and a mention is never reported as a caller.

**Why is the definition "ambiguous"?** More than one declaration with that name exists in the index. Reachability picked the one the anchor reaches; the others are listed in `shadowed` so you can see the choice.

**Is this a replacement for my test suite or my type checker?** No. It chooses what to read; it does not prove behavior. The demo's behavior check exists to show the answer tracks reality, and it runs in disposable copies.

## Evaluate and contribute

```sh
npm test                   # unit, contract, packaging, README transcripts, both examples
node bench/offline.mjs     # deterministic offline benchmark; read-only unless --write
```

A missed caller is the most useful report: share the minimal import shape, the definition you expected and the result you got, with credentials and private code removed. [docs/field-notes.md](docs/field-notes.md) records what the selector found and what it missed on real public repositories, with pinned revisions and budgets. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). The change history is in [CHANGELOG.md](CHANGELOG.md); the live-trial protocol that has **not** been run is in [bench/live/PROTOCOL.md](bench/live/PROTOCOL.md).

[License](LICENSE) · Independent community project. DeepSeek does not maintain or endorse this plugin.
