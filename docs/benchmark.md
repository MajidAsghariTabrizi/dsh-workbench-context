# Benchmark and verification

Everything below was produced by the scripts in this repository on one machine (Windows, Node v24.23.0, pnpm 12.6.0). The committed raw artifact is `bench/results/offline.json`; regenerate it with `node bench/offline.mjs --write`. Lifecycle and end-to-end evidence is captured per run and not committed. n=1 machine; treat timings as indicative.

## 1. Offline, deterministic (no model, no network, no spend)

`node bench/offline.mjs` builds synthetic TypeScript, Python and Go workspaces from fixed seeds with a seeded PRNG (mulberry32) in `bench/gen.mjs`. Seeds are published so anyone can regenerate the same workspaces:

| Set | Seeds | Shape |
|---|---|---|
| gold | 101 (TypeScript), 202 (Python), 303 (Go) | 10 planted targets each, 30 total; workspaces of 70 / 49 / 35 files |
| unseen | 777, 778, 779 | 4 planted targets each, 12 total; seeds never used while building the selector |
| large workspace | 4242 | 1,890 files, 305 directories, one symbol imported 1,503 times |

**What each target plants.** An owner file and exact line, callers that import through a re-export and use an alias, covering tests, same-name declarations in other files, comment-only distractors that mention the name, excluded paths (`node_modules`, build output), and files that must never be disclosed. The generator records the oracle **as it plants**; the selector never sees it.

**Scoring.** A target passes only if all of these hold: `ok` is true; the returned definition path and start line are exactly the planted owner's; every required file (owner, callers, tests) appears in the returned evidence; no forbidden path appears; no secret marker (`not-a-real-secret`, `PRIVATE KEY`) appears anywhere in the result, including the plan; and reported usage is inside the budget. Recall is the share of required files present. `forbidden disclosed` is the mean number of forbidden paths returned per query. Means are rounded to 4 decimals, latency quantiles use nearest-rank on sorted samples with p50 at index `floor(0.5n)` (upper median), and per-query latency is rounded to 2 decimals.

| Gate | What must hold | Result |
|---|---|---|
| gold (30 planted targets, 10 per language) | definition path+line exact, every required caller and test present, no distractor, no excluded content, inside budget | **30 / 30** |
| broken (30 hostile or malformed inputs) | rejected with the right error code (or discloses nothing); host validator rejects bad argument types; excluded content never appears | **30 / 30** |
| unseen (12 holdout targets) | same scoring as gold | **12 / 12** |
| caps (30 targets × 5 budgets: 0 / 1 / default files, 0 / 250 bytes) | usage never exceeds the cap; cap 0 returns nothing and warns; cap 1 returns only the definition | **150 / 150** |

### Simulated legacy scan order vs ranked selector, same targets

| Selector | recall of required files (mean) | distractors disclosed per query (mean) | files (mean) | bytes (mean) |
|---|---|---|---|---|
| simulated legacy scan order, 8-file scan cap | 0.166 | 0.267 | 1.53 | 195 |
| simulated legacy scan order, scan everything | 1.000 | 1.233 | 6.97 | 917 |
| **workbench_context, default 8 files / 6000 bytes** | **1.000** | **0.000** | 5.57 | 627 |

`bench/legacy.mjs` is a **simulated legacy scan order**, not legacy code and not a competitor's implementation: it reproduces the ordering that made the earlier version weak, namely a bounded breadth-first listing that stops at `maxFiles` *before* the path sort, a read step that slices its inputs in path order and walks bytes as it goes, and a symbol query applied as a post-hoc substring filter over what had already been read. The bracketing rows show the two failure modes of that order — a cap applied before ranking loses the definition entirely (recall 0.166), and removing the cap finds everything while disclosing 1.23 distractors per query because nothing was ranked.

**Reading the table (not a matched-output comparison).** All three rows run the same 30 planted targets; the two scan rows are a simulation, and the selector row is the shipped default budget of 8 files / 6000 bytes. The rows do not return the same amount of output, so recall is only meaningful against the budget each row was given: the capped scan reads at most 8 files and returns 1.53 of them (recall 0.166, 0.267 distractors per query), while the selector may return up to 8 and returns 5.57 (recall 1.000, no distractor). The scan-everything row is the other failure mode of an unranked order: full recall, but 6.97 files, 917 bytes and 1.23 distractors per query. The selector returns fewer bytes than scan-everything (627 vs 917) at the same recall because the definition is ranked first and the budget is filled from the top.

### Cost

| Measure | Value |
|---|---|
| selection latency, 30 targets, new selector | p50 0.024 ms · p95 0.043 ms |
| selection latency, simulated scan-all | p50 0.005 ms · p95 0.010 ms |
| index build, three workspaces (70 / 49 / 35 files) | 15.7 / 4.6 / 4.5 ms |
| large workspace (1,890 files, 305 dirs, 1,503 edges to one symbol) | index 23.6 ms · select 4.51 ms · 1,504 items ranked · heap delta ≈ 5.1 MB · definition correct, 8 files / 903 bytes returned, `partial: true` (declared) |

The new selector is slower per query than a substring scan and says so: the scan returns almost nothing correct, the ranked selector spends microseconds to read the import edges.

## 2. Real host contract (no spend)

`npm test` — 72 tests (68 in `test/`, 4 in `examples/checkout/`). Plain `node --test` also runs the two helper modules (`test/memfs.mjs`, `test/fixtures.mjs`) as files with no tests inside, which is why an unfiltered run reports 74; the test count is 72. The contract tests mount the real `ToolRuntime` (dsh-tools 0.1.0-rc.7) with the agent-loop testkit and a fake `fs` service: registration, model-facing schema, output validation against the declared schema, duplicate-registration rejection, disposer, structured errors, package contents.

## 3. Lifecycle in an isolated `DSH_HOME`

`scripts/smoke-isolated.ps1` — 9 steps: pack → pnpm add → bundle list → `--dump-config` (plugin row + config) → boot loads the whole plugin tree → remove (gone from the composed profile) → reinstall (listed again) → sentinel hashes of the real home and global npm root unchanged.

| Host | Lifecycle | End-to-end | Notes |
|---|---|---|---|
| 0.1.0-rc.7 (global install) | **9 / 9** | **11 / 11**, 8.1 s wall | session log `session.jsonl` |
| 0.3.0-rc.4 (pnpm-installed copy in a scratch dir) | **9 / 9** | **11 / 11**, 11.2 s wall | `engines.dsh` is enforced from the manifest without importing the plugin; session log `session.v4.jsonl.zstd` |

Re-run after the selector fix, in a **minimal** isolated `DSH_HOME` (golden path only, no copied home): `pack`,
`install (dsh plugin add)`, `bundle list`, `dump-config` (plugin row and config block), `remove`, `reinstall` and the
five sentinel hashes all pass — 8 of 9 steps. The one step that does not complete is `boot`: the host itself exits with
`user patch-layer watching requires the Cordis HMR service` in that minimal home, and the identical error appears with
the plugin uninstalled (control run), so it is not a plugin finding. That step belongs to the fully provisioned home
used for the two rows above; the end-to-end script needs the same boot path and was not re-run here.

## 4. End-to-end, spend-free

`scripts/e2e-mock.mjs` boots the real `dsh` CLI on the isolated profile with a scripted mock LLM server (`@deepseek-ai/dsh-llm-mock-server`): turn 1 requests a call to `workbench_context`, turn 2 answers "done". The real agent loop and registry execute the packaged plugin against a real on-disk workspace through `ctx.fs`. Checks: CLI exit 0, final text `done`, exactly two model requests, exactly one tool call with the expected arguments, tool result not an error, definition path and line correct, callers listed, plan present and marked `planned`, no excluded content, session log found.

This run found one bug the fake-context tests could not: cordis rejects access to `ctx.lsp` unless the plugin declares it in `inject`. Optional services are now read through `ctx.get()`.

The script clears session state inside the `DSH_HOME` it is given, so it refuses a real home first: the operating-system home, `~/.dsh` and its siblings, a home holding `.credentials.yaml`, or one with a desktop/web profile — before anything is created or moved (unit and CLI-level checks in `test/e2e-guard.test.mjs`). An existing `sessions` directory is moved aside to `sessions.bak-<stamp>` rather than deleted, and the evidence file records where it went.

## 5. The example project is run for real

`node scripts/demo.mjs` runs the shipped `lib/indexer.mjs` and `lib/selector.mjs` against `examples/checkout` alone, through a read-only adapter that refuses any path resolving outside the example root. It prints the transcript shown in the README, asserts the expected answer with its own independent checks (not the selector's scores) and exits non-zero if the answer changes. `test/demo.test.mjs` runs it from three working directories — including a copy of the repository under a path containing a space — compares the transcripts byte for byte after zeroing the one timing field, and checks the exit codes, the adapter's refusal to escape the root, and that the test command the script prints really passes.

`node scripts/demo.mjs --compare` reroutes one import in memory and answers the same request again: the definition and the reached test set move, the call site does not, and the excluded set swaps sides. The behavior flip is shown by each example's own test command running inside two disposable copies of the example (the repository is never edited, and the plugin never executes repository code — the demo does, on copies). The same comparison is available for the Python example (`--example subscriptions --compare`); its behavior check is `python -m tests.test_access` and is skipped with a printed notice when no interpreter is present. `test/readme.test.mjs` regenerates both demo transcripts and the `git grep` transcript and compares them to the fenced blocks in `README.md` between explicit `<!-- check:NAME:start -->` markers, so a documented answer cannot drift from the shipped one.

## 6. Not measured here

- **Model utility** (does a real model produce better changes with this tool?): needs live paired runs with a real provider under an authorized spend ceiling. The protocol is specified in `bench/live/PROTOCOL.md` (repository only, not in the npm package) and **has not been run**; no live result is claimed anywhere.
- **Language-server path**: no LSP provider was mounted in the test homes; the `semantic` upgrade is covered by unit tests with a fake `lsp` service only. On a host without a provider the tool reports `LSP_NOT_MOUNTED`.
- **Memory under sustained load**: the heap delta above is a single measurement without forced GC.
- **Other languages**: only TypeScript/JavaScript, Python and Go are parsed. Rust, Java, Ruby and the rest are indexed as plain text mentions, not as code.
