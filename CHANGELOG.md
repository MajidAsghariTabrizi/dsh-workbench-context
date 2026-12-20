# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Runnable example in `examples/checkout` and a standalone demo (`node scripts/demo.mjs`) that runs the shipped
  selector on it, asserts the expected answer independently of the selector's scores and fails when the answer changes.
- `node scripts/demo.mjs --compare` proves the answer can change: it reroutes one import in memory, reruns the same
  request against the same indexer and selector, and checks that the definition and the reached test set move while
  the call site does not. The behavior flip is confirmed by each example's own test command running in two disposable
  copies of the example; the repository is never edited and the plugin never executes repository code.
- Second example, `examples/subscriptions` (Python): a package re-export, an aliased caller and two same-name decoys
  that are disclosed as shadowed and excluded from evidence (`node scripts/demo.mjs --example subscriptions`).
- `npm run demo` / `npm run demo:compare` scripts, plus `repository`, `homepage` and `bugs` in the manifest.
- README excerpt drift check: the documented transcripts live between explicit `<!-- check:NAME:start -->` markers and
  `npm test` regenerates and compares them (line endings normalized; nothing else), so a documented answer cannot
  drift from the shipped behavior. CI runs both `--compare` proofs.
- CONTRIBUTING.md, issue and pull request templates. CI now runs `npm test`, the demo self-check, and a scan that fails
  when a packed file carries a machine-specific path.

### Fixed
- A file that imported a symbol and mentioned it only inside a string literal was reported as a caller, and the reason
  cited the import binding instead of the calling line. Uses are now real references, and the reason names the line.
- Every import or re-export line of a file now counts as a binding, not a use: a file with two imports of the same
  symbol can no longer be reported as a caller on the strength of its second import statement.
- Python relative imports are resolved statically: `from .policy import x`, `from ..a.b import x` and dotted absolute
  imports resolve to files instead of landing unresolved, and a name imported by a package `__init__.py` is treated as
  a re-export (so the package barrel is an importer, followed through, and not reported as a caller).
- CRLF checkouts no longer change the answer. Every analyzer splits on `\n` and anchors its patterns at the
  line end, so a file with CRLF line endings (a Windows checkout, or a repository that stores CRLF) resolved no
  imports and reported no callers. The indexer now normalizes line endings on read; line numbers, columns and the
  recorded on-disk byte size are unchanged. `.gitattributes` pins the repository to LF, and `test/crlf.test.mjs`
  covers both languages.
- The alias-grep plan row derives `--include=*.py` / `--include=*.js` from the evidence files instead of always
  suggesting TypeScript globs.
- The generated `bench/results/offline.md` ended with a stray blank line; the writer now emits exactly one newline.
- `scripts/e2e-mock.mjs` deleted the `sessions` directory of the home it was given. It now refuses a real home
  (the operating-system home, `~/.dsh`, a home holding `.credentials.yaml`, a desktop/web profile) before touching
  anything, and moves an existing `sessions` directory aside to `sessions.bak-<stamp>` instead of deleting it.

### Changed
- The live benchmark protocol moved to `bench/live/PROTOCOL.md`; the bench tooling no longer names a local workspace.
- `docs/benchmark.md` labels the legacy scan rows as a simulation explicitly and no longer describes the comparison
  as a matched-budget one; the three rows return different amounts of output and recall is stated against each row's
  own budget.

## [0.1.0] - 2026-12-20

### Added
- One opt-in DSH plugin bundle, `dsh-workbench-context`, registering a single read-only tool, `workbench_context`:
  ranked definition, affected callers (including aliased cross-package imports through re-export barrels),
  covering tests, excluded same-name declarations and a short verification plan, inside a strict file and byte budget.
- Pattern-based indexers for TypeScript/JavaScript, Python and Go; optional semantic upgrade through the host
  `lsp` service (definition + references with provenance `lsp`) with automatic static fallback.
- Fully declared output schema with one uniform shape for success and error results.
- Offline deterministic benchmark (gold / broken / unseen / cap gates) and a source-cited model of the legacy
  budget-before-ranking order for comparison.
- Isolated-home lifecycle test and a spend-free end-to-end test against the real CLI with a scripted mock LLM server.

### Fixed relative to the legacy Workbench v5 selector
- Budgets are applied **after** ranking. The legacy index/lsp/dependencies paths consumed the file budget in
  traversal order before any ranking, which returned distractors and lost the definition under a small cap.
- Same-name declarations elsewhere are reported as excluded instead of mixed into the evidence.
- Comment-only mentions are never evidence unless `includeMentions` is set.
- Vendored, built, secret and denied directories are skipped before reading, and counted.
