# Benchmark and verification

Everything below was produced by the scripts in this repository on one machine (Windows, Node v24.23.0, pnpm
12.6.0). Raw artifacts: `bench/results/offline.json` (committed) and the evidence directory named in the pull
request (lifecycle result files, end-to-end session excerpts). n=1 machine; treat timings as indicative.

## 1. Offline, deterministic (no model, no network, no spend)

`node bench/offline.mjs` builds synthetic TypeScript, Python and Go workspaces from fixed seeds. The generator
plants each target (owner file and line, aliased cross-package callers, covering tests, same-name shadows,
comment-only distractors, excluded paths) and records the oracle **as it plants** — the selector never sees it.

| Gate | What must hold | Result |
|---|---|---|
| gold (30 planted targets, 10 per language) | definition path+line exact, every required caller and test present, no distractor, no excluded content, inside budget | **30 / 30** |
| broken (30 hostile or malformed inputs) | rejected with the right error code (or discloses nothing), host validator rejects bad argument types, excluded content never appears | **30 / 30** |
| unseen (12 holdout targets from seeds never used while developing) | same scoring as gold | **12 / 12** |
| caps (30 targets × 5 budgets: 0 / 1 / default files, 0 / 250 bytes) | usage never exceeds the cap; cap 0 returns nothing and warns; cap 1 returns only the definition | **150 / 150** |

### Legacy order vs ranked selector, same targets

| Selector | recall of required files (mean) | distractors disclosed per query (mean) | files (mean) | bytes (mean) |
|---|---|---|---|---|
| legacy budget-before-ranking, 8-file scan cap | 0.166 | 0.267 | 1.53 | 195 |
| legacy budget-before-ranking, scan everything | 1.000 | 1.233 | 6.97 | 917 |
| **workbench_context, default 8 files / 6000 bytes** | **1.000** | **0.000** | 5.57 | 681 |

The legacy numbers come from `bench/legacy.mjs`, a **model** of the v5 order written from its source
(`repo-index.mjs:31` listing stops at `maxFiles` before the sort at `:36`; `readInputs` slices at `:42,45,47`;
`lsp-client.mjs:76` post-hoc substring filter). It is not the legacy code; it reproduces the ordering that matters.

### Cost

| Measure | Value |
|---|---|
| selection latency, 30 targets × 20 runs | p50 0.023 ms · p95 0.053 ms |
| index build, three workspaces (70 / 49 / 35 files) | 13.4 / 1.9 / 2.3 ms |
| large workspace (1,890 files, 305 dirs, 1,503 edges to one symbol) | index 26 ms · select 4.1 ms · 1,504 items ranked · heap delta ≈ 4.8 MB · definition correct, 8 files / 999 bytes returned, `partial: true` (declared) |

## 2. Real host contract (no spend)

`node --test "test/*.test.mjs"` — 26 tests. The contract tests mount the real `ToolRuntime` (dsh-tools 0.1.0-rc.7)
with the agent-loop testkit and a fake `fs` service: registration, model-facing schema, output validation against
the declared schema, duplicate-registration rejection, disposer, structured errors, package contents.

## 3. Lifecycle in an isolated `DSH_HOME`

`scripts/smoke-isolated.ps1` — 9 steps: pack → pnpm add → bundle list → `--dump-config` (plugin row + config) →
boot loads the whole plugin tree → remove (gone from the composed profile) → reinstall (listed again) → sentinel
hashes of the real home and global npm root unchanged.

| Host | Lifecycle | End-to-end | Notes |
|---|---|---|---|
| 0.1.0-rc.7 (global install) | **9 / 9** | **11 / 11**, 8.1 s wall | session log `session.jsonl` |
| 0.3.0-rc.4 (pnpm-installed copy in a scratch dir) | **9 / 9** | **11 / 11**, 11.2 s wall | `engines.dsh` is enforced from the manifest without importing the plugin; session log `session.v4.jsonl.zstd` |

## 4. End-to-end, spend-free

`scripts/e2e-mock.mjs` boots the real `dsh` CLI on the isolated profile with a scripted mock LLM server
(`@deepseek-ai/dsh-llm-mock-server`): turn 1 requests a call to `workbench_context`, turn 2 answers "done".
The real agent loop and registry execute the packaged plugin against a real on-disk workspace through `ctx.fs`.
Checks: CLI exit 0, final text `done`, exactly two model requests, exactly one tool call with the expected
arguments, tool result not an error, definition path and line correct, callers listed, plan present and marked
`planned`, no excluded content, session log found.

This run found one bug the fake-context tests could not: cordis rejects access to `ctx.lsp` unless the plugin
declares it in `inject`. Optional services are now read through `ctx.get()`.

## 5. Not measured here

- **Model utility** (does a real model produce better changes with this tool?): needs live paired runs with a
  real provider and an authorized spend ceiling. The protocol is specified in the pull request; no result is
  claimed.
- **Language-server path**: no LSP provider was mounted in the test homes; the `semantic` upgrade is covered by
  unit tests with a fake `lsp` service only. On a host without a provider the tool reports `LSP_NOT_MOUNTED`.
- **Memory under sustained load**: the heap delta above is a single measurement without forced GC.
