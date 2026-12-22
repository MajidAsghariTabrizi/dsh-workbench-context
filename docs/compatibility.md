# Compatibility

## Historical Workbench operations

The legacy Workbench v5 preset exposed one tool, `workbench`, with ten operations. This plugin is an
independent bundle, not a new version of that preset: it ports the one job that was measured to fail under
budget (navigation context for a symbol change) and deliberately leaves the rest to native DSH tools.

| Legacy operation | What it did (v5) | Status here | Where the need is served |
|---|---|---|---|
| `index` | bounded repo metadata + symbols, budget consumed before ranking | **ported (fixed)** | `workbench_context` builds a bounded index per call and ranks first; nothing is cached across calls |
| `select` | ranked first, ≤12 hits, byte budget 128–6000 (default 2400) | **ported (generalised)** | `workbench_context` with `maxFiles` / `maxBytes`; ranking uses import edges, not only name hits |
| `lsp` | fixed installed Go/Python servers: definition, references, implementation, hover, symbols, diagnostics, rename preview, call hierarchy | **optional** | `useLsp`: definition + references through the host `lsp` service when one is registered; static fallback otherwise |
| `dependencies` | bounded static import scans per language | **ported (partial)** | import edges are first-class evidence (`importer`, alias tracking); no whole-repo dependency report |
| `semantic` | TS/JS binding analysis on supplied file text | **deferred** | not needed for the measured need; the static indexer covers definitions, imports and references |
| `discover` | list registry entries | **unsupported** | the DSH system prompt already lists tools; the plugin adds one |
| `health` | registry and server detection | **unsupported** | the tool output reports `semantic: {available, reason}` and scan statistics per call instead |
| `verify` | ran checks on given paths | **deferred** | the plan is emitted as text with `status: planned`; execution needs an authorized runner |
| `recover` | recovery hints after an error | **unsupported** | out of scope |
| `isolation` | guarded Git worktree operations | **unsupported** | mutating; out of scope for a read-only context tool |

Labels: **ported** = provided by this plugin; **optional** = provided when the host service exists;
**deferred** = intentionally not in 0.1.0; **unsupported** = will not be added (use native DSH tools).

## Host versions

| Host | Tool contract | Lifecycle | End-to-end | Notes |
|---|---|---|---|---|
| 0.1.0-rc.7 (global install on the development machine) | VERIFIED | VERIFIED (isolated home) | VERIFIED (mock LLM, no spend) | `ctx.workingDirectory` is absent; the session header cwd is used |
| 0.3.0-rc.4 (npm latest at the time of writing) | VERIFIED | VERIFIED (isolated home, pnpm-installed copy) | VERIFIED (mock LLM, no spend) | enforces `engines.dsh` from the manifest without importing the plugin; adds `ctx.workingDirectory.ensure`, which the adapter tries first |

Re-checked on 2026-12-22 with @deepseek-ai/dsh 0.1.0-rc.7 in a fresh isolated `DSH_HOME», using the published v0.1.0 tarball: pack, `dsh plugin add», bundle registration, `--dump-config» (plugin row and config present), remove and reinstall all passed; the real home and global npm root were unchanged. The scripted end-to-end (`scripts/e2e-mock.mjs»: real CLI, real agent loop and ToolRuntime, mock model, no spend) passed 11/11 checks — the model called `workbench_context» once with the expected arguments, the definition was correct, callers and the plan were returned, no secret leaked. One host caveat, independent of this plugin: the `headless» bundle disables the boot-time `hmr» row, and the launcher's runtime create of the HMR service races its next await on a freshly installed module graph, so a brand-new home can die at boot with `user patch-layer watching requires the Cordis HMR service». Mounting `- id: hmr, disabled: false, config: { root: [] }» in the profile's `cordis.patch.yml» (the workaround the maintainer's own home documents) removes the race; the same failure reproduces on a plugin-free profile. 0.3.0-rc.4 was not installed on this machine and was not re-verified.

The plugin reads optional services with `ctx.get()` only, so a missing `lsp` or `workingDirectory` service
is a documented fallback, never a crash. `engines.dsh` in `package.json` lists only versions that were actually
exercised by the lifecycle and end-to-end tests.

## Languages

| Language | Definitions | Imports / callers | Tests | Notes |
|---|---|---|---|---|
| TypeScript / JavaScript (`.ts .tsx .mts .cts .js .jsx .mjs .cjs`) | functions, classes, methods, variables, interfaces, types, enums | named, default, namespace, aliased, re-export barrels, dynamic `import()` / `require()` | test/spec files and `__tests__` | bare specifiers resolve through workspace `package.json` (`main`/`module`/`exports`) |
| Python (`.py .pyi`) | `def`, `class`, module constants | `from x import a as b`, `import x as y` | `test_*.py`, `*_test.py`, `tests/` | `a.b.c` module paths resolve from the workspace root and the anchor's package root |
| Go (`.go`) | `func`, methods, `type`, `const`/`var` | single and block imports with aliases, module paths via `go.mod`; same-package callers by reference in the definition's directory | `*_test.go` in the same package | static only; no `go list`; a caller that reaches the symbol through an interface or a function value is invisible |

Static analysis here is pattern based (regular expressions over lines with bounded block detection), not a
parser or a type checker. It is designed to be right about *where* things are and *who imports whom*, and to say
`confidence: static` rather than pretend otherwise.
