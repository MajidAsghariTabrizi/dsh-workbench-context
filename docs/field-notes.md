# Field notes — one symbol, two budgets, six public repositories

What `workbench_context` returned when asked a single question against six public source snapshots, what it
missed, and why. Every number here was produced by the shipped selector at
`05ca85752212a609032d765ddf8d3e958a5cf30f` on Node 24.23.0 with the offline probe in the launch campaign; the
probe talks to `lib/indexer.mjs` and `lib/selector.mjs` through the example filesystem adapter from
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

Cause, isolated with a four-file fixture (a NodeNext-style `./rank.js` import next to a `.ts` source): the
resolver probed `specifier + extension`, so `./rank.js` only ever looked for `rank.js.ts`, `rank.js.js` and
`rank.js/index.ts`. The same fixture with a **real** neighbouring `rank.js` file resolves normally and returns
definition, caller and test — the failure depends on the specifier naming the emitted file, not on the language.

Status: reproduced on `7fff`-era main `05ca857`; a two-line probe of the TypeScript twin of the written extension
fixes the pinned case in a local branch. Until a public revision contains it, treat TypeScript projects that use
`.js` specifiers as unsupported for caller discovery.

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
miss. This is the honest limitation: for Go, treat the answer as a starting point inside one package and grep the
directory.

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
edge and each repeat spends the same excerpt bytes again. A local branch that keeps the first row per
`[kind, path, reason]` turns this case into 5 rows, 927 bytes, `partial: false`, with the other five probe cases
unchanged.

## How to reproduce

```sh
git clone https://github.com/MajidAsghariTabrizi/dsh-workbench-context.git
cd dsh-workbench-context
git checkout 05ca85752212a609032d765ddf8d3e958a5cf30f
node --version          # v24.23.0 was used here; the demo itself needs Node 22+
```

Then check the source lines the selector is expected to find before looking at its output:

```sh
git -C <snapshot> grep -n rankAll -- src            # bandpass: src/rank.ts:87 and src/compile.ts:55
git -C <snapshot> grep -n NewRouteContext -- .      # chi: context.go:33 and mux.go:55
```

Scope of the measurement: six projects, one question each, two budgets, one machine, one Node major. Excerpt bytes
are returned-evidence bytes. No claim is made about model token savings, adoption, or superiority over an editor
or a language server — a language server answers the same question with semantic resolution when one is
available, and `workbench_context` is the no-LSP, budget-limited option.
