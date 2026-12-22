# Field notes — one symbol, two budgets, six public repositories

What `workbench_context` returned when asked a single question against six public source snapshots, what it
missed, and why. Every number here was produced by the shipped selector at
`05ca85752212a609032d765ddf8d3e958a5cf30f` on Node 24.23.0 with the offline probe in the launch campaign; the
[probe](../scripts/field-probe.mjs) talks to `lib/indexer.mjs` and `lib/selector.mjs` through the example filesystem adapter from
`scripts/demo.mjs` and never imports, installs or executes code from the inspected projects.

**Nothing in this file is a claim about the inspected projects' quality or about a fix in them.** Four are the
maintainer's own repositories; two are unrelated open-source projects, used as read-only public snapshots. No
upstream project was run, edited or asked to endorse anything.

Budget A is **4 files / 4,000 bytes**; budget B is **8 files / 8,000 bytes**. Both are the same request
(`intent: change`) at the two budgets, and both are excerpt bytes of returned evidence — not bytes scanned and
not model input.

| Project @ commit | Anchor · symbol | Budget A | Budget B | Verdict |
|---|---|---|---|---|
| free-best-router @ `7c97219` | `src/server.mjs` · `parseSessionId` | 3 files, 859 B | 3 files, 859 B | hit: definition + test + caller |
| universal-engineering-agent @ `d5b3b6b` | `src/kernel.mjs` · `planMission` | 4 files, 1,715 B, `partial` (file-limit:1) | 5 files, 1,773 B, complete | hit; the file cap hid the re-export |
| credence @ `199aa7b` | `src/cli.ts` · `pulse` | 4 files, 1,715 B, `partial` (file-limit:2) | 6 files, 1,949 B, complete | hit; the anchor file itself fell below the cutoff |
| bandpass @ `5171ee2` | `src/compile.ts` · `rankAll` | 1 file, 211 B, `partial: false` | 1 file, 211 B, `partial: false` | **miss**: the call at `src/compile.ts:55` was not returned |
| pallets/flask @ `7fff56f` | `src/flask/cli.py` · `get_load_dotenv` | 4 files, 3,977 B, `partial` (byte-limit:36), 32 rows | 4 files, 7,901 B, 68 rows | hit; 32 rows carried only 5 distinct findings |
| go-chi/chi @ `71307f9` | `mux.go` · `NewRouteContext` | 2 files, 279 B, `partial` with no reason | 2 files, 279 B, `partial` with no reason | **miss**: the same-package call at `mux.go:55` |

**Re-measured on v0.1.0 (2026-12-22, same probe, same snapshots):** bandpass returns 4 files / 596 B with the caller at `src/compile.ts:55`; pallets/flask returns 5 rows / 927 B with `partial: false`; go-chi/chi returns 4 files / 588 B at 4/4,000 with `mux.go:55` and `mux_test.go`, and 5 files / 710 B complete at 8/8,000. The other three cases are byte-identical. The table above stays as the historical record at `05ca857`.

## Positive case — free-best-router

Question: *what breaks if I change how the router reads a session ID?* The rule is
[`src/pins.mjs:12`](https://github.com/MajidAsghariTabrizi/free-best-router/blob/7c972197a81a5c2c353e2adb753000a2488e496f/src/pins.mjs#L12),
the call is
[`src/server.mjs:190`](https://github.com/MajidAsghariTabrizi/free-best-router/blob/7c972197a81a5c2c353e2adb753000a2488e496f/src/server.mjs#L190),
the input check is
[`test/session-pins.test.mjs:187`](https://github.com/MajidAsghariTabrizi/free-best-router/blob/7c972197a81a5c2c353e2adb753000a2488e496f/test/session-pins.test.mjs#L187).

Returned at both budgets, in rank order:

```text
definition | src/pins.mjs        | function parseSessionId (exported)
test       | test/session-pins.test.mjs | imports parseSessionId from src/pins.mjs and uses it at line 187
caller     | src/server.mjs       | imports parseSessionId from src/pins.mjs and uses it at line 190
```

3 files, 859 excerpt bytes, `partial: false`, `omitted.mentions 0`. That is the review list I would start from;
the tests still have to run before a merge.

## Miss 1 — bandpass, a TypeScript `.js` specifier

Question: *what calls `rankAll`?* The definition is at
[`src/rank.ts:87`](https://github.com/MajidAsghariTabrizi/bandpass/blob/5171ee2e81bc7b875a93312b2b4d3e67d0012464/src/rank.ts#L87)
and the call is at
[`src/compile.ts:55`](https://github.com/MajidAsghariTabrizi/bandpass/blob/5171ee2e81bc7b875a93312b2b4d3e67d0012464/src/compile.ts#L55),
imported on
[`src/compile.ts:20`](https://github.com/MajidAsghariTabrizi/bandpass/blob/5171ee2e81bc7b875a93312b2b4d3e67d0012464/src/compile.ts#L20)
as `from './rank.js'`.

Observed at `05ca857`: the definition alone, 1 file, 211 bytes, at **both** budgets, with `partial: false` and no
`partialReasons`. `partial: false` can tell you the list was not cut short. It cannot tell you the list contained
everything that mattered.

The import in the TypeScript source names the emitted JavaScript file. A four-file fixture at
`05ca857` confirms that the resolver checks literal paths and appends candidate extensions, but does
not substitute `.ts` for `.js`. With a real neighboring `rank.js`, the caller and test appear.
[PR #3](https://github.com/MajidAsghariTabrizi/dsh-workbench-context/pull/3) fixed it: the resolver now probes the
TypeScript twin of the written extension after the literal file was tried. On v0.1.0 the pinned case returns 4 files,
596 B — definition, caller at `src/compile.ts:55`, test and the re-export barrel. The table records the historical
baseline at `05ca857`. Re-run the probe to check your own revision.

## Miss 2 — go-chi/chi, a same-package call

Question: *what calls `NewRouteContext`?* The definition is at
[`context.go:33`](https://github.com/go-chi/chi/blob/71307f9b7e4e9527638bc951c42b782cd1560331/context.go#L33). The
missed call is on
[`mux.go:55`](https://github.com/go-chi/chi/blob/71307f9b7e4e9527638bc951c42b782cd1560331/mux.go#L55) — same
package, no import statement.

Observed: `context.go` plus `middleware/get_head.go` (which imports the module), 2 files, 279 bytes, at both
budgets, with `partial: true` and **no** `partialReasons`. The selector builds caller evidence from import edges
and same-package *test* files; a same-package non-test caller has no edge, so it is never a candidate. The
`partial` flag here comes from 14 ranked items of which 12 were dropped without incrementing any `omitted`
counter (Go import edges carry `line: 0`, so their excerpt range is empty) — a reporting bug independent of the
miss. [PR #5](https://github.com/MajidAsghariTabrizi/dsh-workbench-context/pull/5) fixed all three: on v0.1.0 the
pinned case returns 4 files / 588 B at 4/4,000 with `mux.go:55` (`same-package call at line 55`) and `mux_test.go`,
5 files / 710 B complete at 8/8,000, and a dropped item is now counted as `empty-excerpt`. Remaining Go limits: a
caller in another package that reaches the symbol through an interface or a function value is still invisible to
static analysis; treat the answer as a starting point and run the tests.

## Finding 3 — pallets/flask, duplicate evidence rows

Question: *what reads the `.env` decision?* The definition is at
[`src/flask/helpers.py:35`](https://github.com/pallets/flask/blob/7fff56f5172c48b6f3aedf17ee14ef5c2533dfd1/src/flask/helpers.py#L35),
with callers at
[`src/flask/cli.py:322`](https://github.com/pallets/flask/blob/7fff56f5172c48b6f3aedf17ee14ef5c2533dfd1/src/flask/cli.py#L322)
and
[`src/flask/app.py:623`](https://github.com/pallets/flask/blob/7fff56f5172c48b6f3aedf17ee14ef5c2533dfd1/src/flask/app.py#L623).

Observed at 4 files / 4,000 bytes: 4 files returned in **32 evidence rows** whose `[kind, path, reason]` triples
collapse to **5 distinct findings**, 3,977 bytes spent, `byte-limit:36` reported as omitted. At 8 files / 8,000
bytes: 68 rows, again 5 distinct findings, 7,901 bytes. **32 rows are not 32 callers.**

Cause, isolated with a four-file fixture (a package `__init__` re-exporting several names from one module, and a
module importing two of them): one evidence row is emitted per import edge, so the same finding repeats once per
edge and each repeat spends the same excerpt bytes again. In the isolated run of
[PR #4 at 8c1713b](https://github.com/MajidAsghariTabrizi/dsh-workbench-context/commit/8c1713b84783e54adffaa8f56344ebfb444af508),
that case returns 5 rows and 927 bytes with `partial: false`. PR #4 is merged in v0.1.0 with a stronger key
(kind, path, provenance, reason, ranges, alias, via) so distinct semantic references in one file survive. These
counts describe the Flask query only.

## How to reproduce

From a checkout containing this document and `scripts/field-probe.mjs`, run the following in a fresh
working directory. Use a clean checkout with LF line endings for byte comparisons. The commands
download six public repositories and a separate copy of the historical selector. Review the
selector and probe first. The six target repositories are read as source text only.

```sh
# Start at the checkout containing the probe. Use a fresh temporary directory.
PROBE="$PWD/scripts/field-probe.mjs"
cd "$(mktemp -d)" || exit 1
git clone --no-checkout https://github.com/MajidAsghariTabrizi/dsh-workbench-context.git baseline
git -C baseline checkout --detach 05ca85752212a609032d765ddf8d3e958a5cf30f
mkdir snapshots
git clone --no-checkout https://github.com/MajidAsghariTabrizi/free-best-router.git snapshots/free-best-router
git -C snapshots/free-best-router checkout --detach 7c972197a81a5c2c353e2adb753000a2488e496f
git clone --no-checkout https://github.com/MajidAsghariTabrizi/universal-engineering-agent.git snapshots/universal-engineering-agent
git -C snapshots/universal-engineering-agent checkout --detach d5b3b6bcdff9f2d3220e3caa0f642feb294d94c9
git clone --no-checkout https://github.com/MajidAsghariTabrizi/credence.git snapshots/credence
git -C snapshots/credence checkout --detach 199aa7b751f2437ee275457a54358a0097d4c384
git clone --no-checkout https://github.com/MajidAsghariTabrizi/bandpass.git snapshots/bandpass
git -C snapshots/bandpass checkout --detach 5171ee2e81bc7b875a93312b2b4d3e67d0012464
git clone --no-checkout https://github.com/pallets/flask.git snapshots/flask
git -C snapshots/flask checkout --detach 7fff56f5172c48b6f3aedf17ee14ef5c2533dfd1
git clone --no-checkout https://github.com/go-chi/chi.git snapshots/chi
git -C snapshots/chi checkout --detach 71307f9b7e4e9527638bc951c42b782cd1560331
git -C snapshots/bandpass grep -n rankAll -- src/compile.ts
git -C snapshots/chi grep -n NewRouteContext -- mux.go
node "$PROBE" ./baseline ./snapshots > baseline.jsonl
```

Expect 12 JSON lines, one for each project and budget. To compare a later trusted selector, repeat the
last command with its checkout path in place of `./baseline` and a separate output filename.
The probe imports modules from the selector path. Use only a reviewed plugin checkout in that slot.

Scope of the measurement: six projects, one question each, two budgets, one machine, one Node major. Excerpt bytes
are returned-evidence bytes. No claim is made about model token savings, adoption, or superiority over an editor
or a language server — a language server answers the same question with semantic resolution when one is
available, and `workbench_context` is the no-LSP, budget-limited option.
