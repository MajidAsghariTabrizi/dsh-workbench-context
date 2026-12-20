# Live paired-benchmark protocol

LIVE = real model calls through the real dsh CLI (headless), so real spend. The operator starts every live
command; nothing in this document has been run against the model yet. Everything the runner writes lives under
`bench/live/` (`ledger/` and `results/` are gitignored).

This protocol lives in the repository and is **not** part of the published npm package: the live trial needs a
private task suite that is not distributed here. Point the runner at your own suite with `LIVE_SUITE_ROOT`
(a directory holding `runner.py`, `manifest.json` and `validation.json`); the suite is read-only and is only
ever touched through its own `runner.py`. The demo, the unit tests and the offline benchmark need none of this.

Runner: `node bench/live.mjs` (Node 24, ESM, no dependencies; helpers in `bench/live/lib/`). Machine facts
below are for the host that produced them: Windows, Node v24.23.0, Python 3.14.3, dsh 0.1.0-rc.7.

## 1. Design

| Item | Value |
|---|---|
| Tasks | 30 frozen ids `01`..`30` from the suite `manifest.json`, manifest order |
| Arms | A = profile `bench-a` (bundles `@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-headless`) · B = `bench-b` (same + the plugin bundle `dsh-workbench-context`) |
| Rounds | 3 · **180 task-runs** = 30 × 2 × 3 |
| Order | sequential, one task-run at a time, **round-major**: a whole round over all tasks completes before the next starts, so a partial invocation still yields a complete paired comparison at every round boundary |
| Arm order | alternates by round (AB/BA reversal): round 1 A then B, round 2 B then A, round 3 A then B, per task |
| Prompt | identical for both arms: isolation rules + the task prompt + `allowedOperations` from `materialize` + finish instructions |
| Model route | the operator's default route, unchanged (no provider/model rows in any overlay); the REAL `DSH_HOME` is used in place, never copied |
| Agent budget | 300 s per task-run (hard cap 900 s). The suite README defines `timeoutSeconds` as the *grader* bound, not the agent budget, so the manifest value is not used |
| Isolation per run | fresh worktree (`materialize` with trial `<run-id>-r<round>-<arm>`), per-run overlay, session log under the ledger dir, grading through `runner.py grade` |

### One task-run

```mermaid
sequenceDiagram
    participant R as bench/live.mjs
    participant P as runner.py (suite)
    participant W as worktree (fresh copy)
    participant D as dsh CLI (profile bench-a / bench-b)
    participant L as session.jsonl (ledger)
    R->>P: materialize <id> <trial>
    P-->>R: {worktree, prompt, allowedOperations}
    R->>W: write overlay (title-llm off, jsonl root, compression none)
    R->>D: spawn --profile <arm> --patch <overlay> "<prompt>" (cwd = worktree, timer kill)
    D->>L: events (assistant/chunk usage, assistant/message route, tool/call, turn/end)
    D-->>R: exit code / stdout / stderr (or timedOut)
    R->>L: parse: usage, per-turn route, tool calls, final text, turn/end, quota signals
    R->>P: grade <id> <trial> (copy + stripped env + python -I -B)
    P-->>R: {status: PASS | FAIL | ERROR}
    R->>R: write ledger/<run-id>/<task>-r<round>-<arm>.json (tmp + rename)
```

Statuses: `passed` · `failed` (exactly as the grader reports; grader ERROR is ungraded → `session_error`,
never a negative control) · `session_error` (no completed `turn/end`, non-zero exit, no session log, or
grader ERROR) · `provider_quota` · `timeout` (timer kill at the agent budget) · `skipped` (infrastructure
failure before the CLI ran, e.g. materialize). Precedence: timeout → quota (only when the turn did not
complete) → session_error → grade.

**Resume.** A record with a final status (`passed`, `failed`, `session_error`, `timeout`) is skipped on the
next invocation with the same `--run-id`. `provider_quota` and `skipped` are never final and are re-run.
Re-running the same command is therefore always safe; a timed-out or errored run is only re-run after its
record is deleted on purpose.

## 2. Spend guard and quota handling

Hard ceilings are **1.25× the owner-authorized design estimate**. Before every task-run the runner sums the
usage of every record of the run (main + compaction usage; both cost real tokens) and **stops with exit code 3**
and `status: "budget_exhausted"` written into `bench/live/results/<run-id>-summary.json` when a ceiling is
exceeded.

| Bucket | Authorized design | Hard ceiling | Raw keys mapped (substring, case-insensitive) |
|---|---|---|---|
| input | 5,600,000 | **7,000,000** | `input`, `prompt` |
| cache-read | 28,000,000 | **35,000,000** | `cacheRead`, `cache_read`, `cached` (tested before input, so `cachedInputTokens` is not double-read) |
| output | 2,000,000 | **2,500,000** | `output`, `completion` |

Raw keys are recorded exactly as the provider reports them (`Observed` on this host: `inputTokens`,
`outputTokens`, `cacheReadTokens`). The mapping used is stored in every summary. A bucket whose key was
never observed is named as **not observed** in the summary, not zero-filled; keys that match no bucket are
listed as unmapped and never silently dropped.

**Quota / rate limit** (`429`, `RATE_LIMIT`, `QUOTA`, "rate limit", "too many requests",
"insufficient_quota") is detected only in structured failure fields (`turn/end` reason, `llm/retry` failure)
and in the CLI's stderr — never in tool output inside the session, which may legitimately quote such text.
Observed non-quota failures (`AUTH`, `SERVER`) map to `session_error`. A quota run is recorded as
`provider_quota` (never pass or fail), the loop continues with the next task-run, and the run is re-queued at
the back of the queue **at most 2 more times** in the same invocation, **≥ 10 minutes** after the quota event
(a countdown line is printed while waiting).

## 3. Commands (run from the repository root)

~~~powershell
# 0. Build the plugin tarball if dist/ does not contain it (gitignored build artifact)
npm pack --pack-destination dist            # -> dist/dsh-workbench-context-0.1.0.tgz

# 1. Setup — idempotent, no model call. Creates ONLY the two new profiles and verifies them.
node bench/live.mjs setup                   # add --pack to run the npm pack step first

# 2. Dry-run — the pipeline proof, no model call (exit 0 = all checks passed)

**Route guard (mandatory).** A headless run uses the owner's settings default model; a `--patch` row cannot
override it and this runner never edits settings. The operator names the authorized route with
`--expect-route provider/model`; before the first model call the settings default must already equal it, and any
executed task-run that turns out to have used another route stops the whole invocation (exit 4, record kept as
non-final `route_mismatch` evidence):

```powershell
node bench/live.mjs route --expect-route zai/glm-5.4   # prints the settings default and whether it matches (no model call)
```
node bench/live.mjs run --dry-run

# 3. One-pair pilot — one task, one round, both arms (2 task-runs, A then B)
node bench/live.mjs run --tasks 01 --rounds 1 --run-id live-pilot
node bench/live.mjs summary --run-id live-pilot

# 4. Full run — 180 task-runs; re-run the same line to resume after any interruption
node bench/live.mjs run --run-id live-20261220-1530
node bench/live.mjs summary --run-id live-20261220-1530

# Optional: plan only / cap an invocation / pin the expected route in the summary
node bench/live.mjs plan [--tasks 01,02] [--rounds 1] [--json]
node bench/live.mjs run --max-runs 10 --run-id live-20261220-1530
node bench/live.mjs summary --run-id latest --expect-route <provider>/<model>
~~~

Default `--run-id` is `live-YYYYMMDD-HHMMSS`; pass an explicit one for anything you intend to resume.
Exit codes: 0 ok · 1 usage/setup/pipeline error · 3 budget exhausted.

What `setup` does, exactly: scaffolds `<DSH_HOME>/profiles/bench-a` and `bench-b` (`DSH_HOME` = `LIVE_DSH_HOME`, default `~/.dsh`) the way
`dsh plugin` does on rc.7 (`package.json` with `dsh.profile.bundles`, an empty `cordis.patch.yml`, a
`pnpm-workspace.yaml` with `nodeLinker: hoisted` / `autoInstallPeers: false`; existing files are never
touched), then for bench-b only: `pnpm remove dsh-workbench-context` (errors ignored) → `pnpm add
--ignore-scripts <repo>/dist/dsh-workbench-context-0.1.0.tgz` → add
`dsh-workbench-context` to `dsh.profile.bundles` (`package.json` rewritten as UTF-8 **without BOM**). It then
verifies both arms with `dsh --profile <arm> --dump-config`: bench-b must contain the row
`id: dsh-workbench-context` (regex `^\s*-?\s*id: dsh-workbench-context\s*$`), bench-a must not; it fails
loudly otherwise. No other profile is touched.

What `--dry-run` proves, in order (all without a prompt, so without a model call): setup rows → an **untouched**
worktree for the first selected task materialized and graded through `runner.py grade` (must equal the suite's
validation baseline, `FAIL`) → the per-run overlay composed through `bench-b --patch --dump-config`
(`session-title-llm disabled: true`, `compression: none`, `packChunks: false`) → the whole bench-b profile
**booted** in that worktree with `--help` (every plugin loads with the overlay) → the full execution plan
printed → a ledger skeleton `bench/live/ledger/<run-id>/plan.json` written (no task-run records).

**Cleanup:** delete `<DSH_HOME>/profiles/bench-a` and `<DSH_HOME>/profiles/bench-b`.
Ledger trials remain in the suite's own trials directory (`<LIVE_SUITE_ROOT>/../trials/<id>/` as the suite
lays them out); delete them there if the worktrees are no longer wanted.

## 4. Evidence

Ledger record `bench/live/ledger/<run-id>/<task>-r<round>-<arm>.json` (atomic tmp + rename, UTF-8 no BOM):
`task`, `title`, `category`, `round`, `arm`, `armOrder` (AB/BA), `positionInPair`, `orderPos` (stable
position in the 30×3×2 matrix), `attempts`, `startedAt`, `finishedAt`, `wallMs`, `cliExitCode`, `timedOut`,
`status`, `error`, `grade {exitCode, status, reason, stderrTail, ms}`, `route {provider, model, distinct[],
perTurn[]}`, `routeCaptured`, `usage` (raw keys, summed), `usageSource`, `compactionUsage`, `compactions`,
`toolCalls`, `workbenchCalls` (`tool/call` events named `workbench_context`), `toolErrors`, `retries`,
`quotaSignal`, `finalText` (first 600 chars), `finalTextSource`, `lastTurnEnd`, `eventCount`, `sessionId`,
`sessionLog`, `overlay`, `promptChars`, `worktree`, `trial`, `agentTimeoutMs`, `stderrTail`.

Summary `bench/live/results/<run-id>-summary.{json,md}`: pass counts per arm × round, per-task paired table
(both / A / B / neither / n/a / incomplete), mean wall time, usage per bucket with the key mapping and the
not-observed buckets, toolCalls and `workbench_context` calls per arm, route distribution with a warning for
any run on an unexpected route (the modal route unless `--expect-route`) and for any run whose route could not
be captured (stored `null`, never invented), non-final statuses, missing runs, non-zero exit codes. Results
are never merged with any historical file from an earlier private suite.

Per-run overlay (UTF-8 no BOM, literally starts with `- id:`):

~~~yaml
- id: session-title-llm
  disabled: true
- id: session-persistence-jsonl
  config:
    root: '<ledger>/<run-id>/sessions/<task>-r<round>-<arm>'   # forward slashes
    compression: none
    packChunks: false
~~~

## 5. What was observed vs inferred (session log, rc.7)

| Fact | Badge | Evidence |
|---|---|---|
| Usage: one `assistant/chunk` with `chunk.type: "usage"` per step, `data.chunk.usage = {inputTokens, outputTokens, cacheReadTokens?}` | Observed | 40 real session logs decompressed read-only (`zstd`), 820 usage chunks |
| Per-step route: `assistant/message` → `data.message.source.{provider,model}` (authoritative: 255 messages in a 262-step session) | Observed | same logs |
| `request/context {provider, model}` exists but is not per step (4 events in 262 steps) — fallback only, as is `router/decision.actual` | Observed | same logs |
| `compaction/summary` carries its own `usage` and `provider/model` (a real model call) | Observed | same logs |
| `turn/end` kinds `completed \| error \| aborted \| interrupted`; error codes `RATE_LIMIT`, `QUOTA`, `AUTH`, `SERVER` | Observed | same logs |
| Default persistence writes zstd (`session.jsonl.zstd`); `compression: none` → `session.jsonl` | Observed | plugin source `dsh-session-persistence-jsonl/lib/index.js` + `sessions/` tree |
| With a custom `root`, the log lands at `<root>/<cwd-slug>/<session-dir>/session.jsonl` | Inferred | plugin `logPath(root, cwd, id)` + the real `sessions/` layout; the runner searches `<root>/**/session.jsonl` so the exact slug does not matter |
| `--dump-config` auto-inits a profile | **Refuted** on rc.7 | it exits 1 for custom names; only `web`/`headless` have templates (`dsh-app-boot/lib/index.js:541-545`) |
| Profile boot overhead ≈ 10–15 s is inside every `wallMs` | Observed (n=2) | dry-run boot check |

**Not known until the first live run:** the route the owner's default resolves to for these profiles; whether
`cacheReadTokens` appears on that route (the bucket is then reported as not observed); the real per-run
session path under the overlay root.
