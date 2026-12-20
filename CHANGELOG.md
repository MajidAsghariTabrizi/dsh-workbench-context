# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Runnable example in `examples/checkout` and a standalone demo (`node scripts/demo.mjs`) that runs the shipped
  selector on it, asserts the expected answer independently of the selector's scores and fails when the answer changes.
- CONTRIBUTING.md, issue and pull request templates. CI now runs `npm test`, the demo self-check, and a scan that fails
  when a packed file carries a machine-specific path.

### Fixed
- A file that imported a symbol and mentioned it only inside a string literal was reported as a caller, and the reason
  cited the import binding instead of the calling line. Uses are now real references, and the reason names the line.

### Changed
- The live benchmark protocol moved to `bench/live/PROTOCOL.md`; the bench tooling no longer names a local workspace.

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
