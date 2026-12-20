# dsh-workbench-context

**An opt-in plugin for [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) that gives a model the right code context for a symbol change — the ranked definition, the callers that will break (including aliased cross-package imports through re-export barrels), the tests that cover it, the same-name declarations it must *not* confuse it with, and a verification plan — inside a strict file and byte budget.**

One bundle. One read-only tool, `workbench_context`. No writes, no shell, no network, no provider changes.
Install it into a profile to try it; remove it with two commands.

| | |
|---|---|
| Package | `dsh-workbench-context` 0.1.0 (MIT) · ESM · Node ≥ 22 |
| Tool | `workbench_context` — read-only, concurrency-safe, ~20 s timeout |
| Host contract | VERIFIED on DSH 0.1.0-rc.7 and 0.3.0-rc.4 (`engines.dsh` lists exactly these) — see [Compatibility](docs/compatibility.md) |
| Languages | TypeScript/JavaScript · Python · Go |
| Verification | 26 unit/contract tests · offline benchmark gates 30/30 · 30/30 · 12/12 · 150/150 · isolated-home lifecycle 9/9 on both hosts · end-to-end 11/11 on both hosts (mock model, no spend) |

## Why

The measured need: a developer changes a symbol and the model needs the definition, the affected callers, the
relevant tests and a verification plan **within a strict context budget**. The legacy Workbench v5 navigation paths (`index`, `lsp`, `dependencies`) spent
their file budget in traversal order *before* any ranking, so under a small cap they returned distractors and lost
the definition (its `select` op already ranked first; this plugin generalises that order to the whole path). This plugin ranks first and budgets after. Same synthetic workspaces, same limits, oracle recorded by
the generator — not by the selector (offline benchmark, 30 planted targets, deterministic):

| Selector | recall of required files | distractors disclosed per query | files | bytes |
|---|---|---|---|---|
| legacy order, 8-file scan cap | 0.17 | 0.27 | 1.5 | 195 |
| legacy order, scan everything | 1.00 | 1.23 | 7.0 | 917 |
| **workbench_context (defaults)** | **1.00** | **0.00** | 5.6 | 681 |

Ranking is cheap: 1,504 ranked items over 1,890 files in 4.1 ms (p95 selection latency 0.053 ms on the 30 targets).

## Install

Packaged as a tarball (no npm publish yet). Full walkthrough with expected output: [docs/install.md](docs/install.md).

```sh
# 1. install into a profile (forwards to pnpm in the profile directory)
dsh plugin --profile headless add ./dsh-workbench-context-0.1.0.tgz
# 2. register the bundle: add "dsh-workbench-context" to dsh.profile.bundles in
#    `$DSH_HOME/profiles/headless/package.json`  (one line; this step is not done by the CLI)
# 3. verify the composed profile lists it with its config
dsh --profile headless --dump-config | grep -A8 '== dsh-workbench-context'
```

Uninstall: `dsh plugin --profile headless remove dsh-workbench-context` and delete the `"dsh-workbench-context"` entry from the
same `bundles` list. Nothing else is touched: no global packages, no settings, no credentials.

## The tool

```jsonc
// arguments (anchor or symbol is required; everything else has a default)
{ "anchor": "packages/beta/src/checkout.ts", "symbol": "canOrder", "intent": "change",
  "maxFiles": 8, "maxBytes": 6000, "includeMentions": false,
  "line": 12, "character": 5 }   // line/character: analyse the identifier at a 1-based position instead
```

| Intent | Returns |
|---|---|
| `change` (default) | definition, affected callers, covering tests, excluded same-name declarations, verification plan |
| `read` | definition and the direct context only |
| `test` | tests and callers only |

Output is one JSON object with a stable shape for success **and** errors (the registry validates it against the
declared schema): `definition`, `evidence[]` (kind `definition | caller | test | importer | mention`, ranges with
text, `provenance: static | lsp`, a human-readable `reason`), `shadowed[]` (same-name declarations that were
excluded and why), `plan[]`, `usage` (files, bytes, estimated tokens ≈ bytes/4), `omitted`, `warnings`,
`semantic`, `stats`. Error codes: `INVALID_ARGS`, `INVALID_LIMITS`, `WORKSPACE_REQUIRED`, `WORKSPACE_UNREADABLE`,
`ANCHOR_NOT_FOUND`, `ANCHOR_UNREAD`, `SYMBOL_NOT_FOUND`.

A real result, produced through the real CLI by the end-to-end test (mock model, no spend):

```text
workbench_context deep02 — anchor packages/p05/src/consumer_t1_c0.ts — intent change
Definition: packages/p02/src/rules/deep/owner.ts:3-6 (function, exported, static, static)
Evidence: 2 caller(s), 1 test(s), 1 re-export(s), 0 mention(s) — 5 file(s), 748 bytes (~187 tokens est.; limits 8 files / 6000 bytes)

1. [definition] packages/p02/src/rules/deep/owner.ts 3-6 — function deep02 (exported) (static)
   export function deep02(cart: Cart): boolean {
     if (!cart || cart.items.length === 0) return false;
     return cart.total >= 0;
   }

2. [caller] packages/p05/src/consumer_t1_c0.ts 1-3 — imports deep02 from packages/p02/src/index.ts and uses it at line 2 (static, via packages/p02/src/index.ts)
...
Plan:
  1. test: node --test packages/p02/src/rules/deep/owner.test.ts — node:test files that reference the symbol [planned]
  2. typecheck: npx tsc --noEmit -p packages/p02 — TypeScript consumers of a changed signature [planned]
  3. verify — verify is a plan until an authorized runner executes the checks [planned]
LSP: not used (LSP_NOT_MOUNTED)
Scan: 54 files, 44 dirs, 7416 bytes read, 4 edges, 340 ms
```

## Configuration (profile patch row)

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | register the tool |
| `useLsp` | `true` | ask the host `lsp` service (when mounted) for definition + references; static fallback with a stated reason |
| `maxFiles` / `maxBytes` | `8` / `6000` | default evidence budget; a call may lower it (`maxFiles`/`maxBytes` arguments) |
| `maxElapsedMs` | `4000` | index walk deadline; a partial walk is reported, never hidden |
| `timeoutMs` | `20000` | tool execution timeout |
| `includeMentions` | `false` | list files that only mention the name without an import edge |

## What it will not do

- It does not write, rename, run tests or execute the plan. `plan[].status` is `planned` until an authorized runner acts.
- It does not cache: every call re-reads the workspace, so stale edits are never served (tested).
- It does not read excluded content: dependency and build directories, secret files, denied directories, symlinks,
  files over 1 MiB; all counted under `stats.skipped` and never leaked (30 hostile-input gates).
- It is pattern based, not a type checker; evidence says `provenance: static` unless the language server confirmed it.
- Budgets are **bytes**, not model tokens. `estimatedTokensApprox` is bytes/4, labelled as an estimate.

## Verify it yourself

```sh
pnpm install --ignore-scripts
node --test "test/*.test.mjs"        # 26 tests: pure core, real ToolRuntime contract, package contents
node bench/offline.mjs               # gates: gold 30/30 · broken 30/30 · unseen 12/12 · caps 150/150
scripts/smoke-isolated.ps1 -DshHome <dir> -Profile headless   # lifecycle in an isolated DSH_HOME, 9 steps
node scripts/e2e-mock.mjs <dir> --out <evidence-dir>          # real CLI, scripted mock model, no spend
```

Methodology, raw numbers and limits: [docs/benchmark.md](docs/benchmark.md). Ten legacy operations and where each
need is served: [docs/compatibility.md](docs/compatibility.md).

## Provenance

Independent reimplementation. It recovers the verified core of the owner's Workbench v5 selector (rank first,
budget after) as a pure module, fixes the legacy budget-order defect, and ships it as a normal DSH bundle with a
fully declared output contract. It shares no code with the Workbench preset and does not modify it.

## Trademark

`dsh-workbench-context` is an independent, community plugin **compatible with DeepSeek Harness**; it is not
affiliated with, endorsed by, or sponsored by DeepSeek. "DSH" is used as the upstream brand guidelines recommend
for plugin names.

## License

[MIT](LICENSE) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)