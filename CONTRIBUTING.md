# Contributing

Bug reports, missed-caller examples and small focused pull requests are all welcome. This project is maintained by one person in the open, so the most useful contributions are the smallest ones that come with a failing test.

## Set up

Node 22 or newer (tested on 22 and 24). Nothing needs to be built.

```sh
pnpm install --frozen-lockfile --ignore-scripts    # or: npm install
npm test                                           # unit, boundary, host-contract, packaging, both demos, README drift
node scripts/demo.mjs                              # demo self-check (exit 0 = expected answer)
node scripts/demo.mjs --compare                    # proof that the answer can change (exit 0 = as expected)
node scripts/demo.mjs --example subscriptions      # the Python example
node bench/offline.mjs                             # offline benchmark; read-only unless --write
```

`npm test` runs the explicit list in `package.json`: `test/*.test.mjs` (46 tests) and the two example test files (4 tests). Plain `node --test` discovers more widely and also loads the helpers `test/memfs.mjs` and `test/fixtures.mjs` as empty test files, so prefer `npm test` when you quote a number. The benchmark never touches the working tree unless you pass `--write`, and it writes results with timings in them — do not hand-edit `bench/results/`.

## Add one case

Pick the layer your case belongs to and add it there. Do not add a new test file kind, a new dependency, or a new runner.

| Your case | Where it goes | How to run it |
|---|---|---|
| A selector or indexer behaviour (cap, alias, decoy, error, hidden file) | `test/selector.test.mjs`, `test/indexer*.test.mjs`, `test/languages.test.mjs` | `node --test test/<file>` |
| A missed caller you can reproduce in the small example | `examples/checkout/` plus one assertion in `verifyDemo()` in `scripts/demo.mjs` | `node scripts/demo.mjs` |
| A retrieval claim you think the benchmark gets wrong | a generated case in `bench/gen.mjs` (keep the seeds) | `node bench/offline.mjs` |
| A host or packaging contract (tool schema, plugin entry, tarball content) | `test/host.test.mjs`, `test/package.test.mjs` | `node --test test/<file>` |
| The standalone demo's answer or its refusal to leave the example root | `scripts/demo.mjs` `verifyDemo()` and `test/demo.test.mjs` | `node --test test/demo.test.mjs` |

A missed caller is the case we most want. A minimal reproduction has: the file that defines the symbol, the file that uses it (with the import line and the call line), the symbol name, the anchor you passed, and the result you got. Redact anything private first — see [SECURITY.md](SECURITY.md).

## Rules that keep the claims honest

1. **A bug gets a failing test before the fix.** Name it `FAILING FIRST: ...` in the test title, the way the existing ones are named.
2. **Never weaken an assertion, a grader or a fixture to make a check pass.** If a case is out of scope, narrow the documentation instead and record the limitation.
3. **No mock selectors, precomputed answers or fixture-specific ranking.** A demo must run the shipped `lib/` code.
4. **No timings in snapshots.** Output that is compared between runs must not contain wall-clock numbers.
5. **No new runtime dependency, no shell execution, no network.** The plugin is read-only static analysis.
6. **No machine paths.** Do not commit absolute paths, usernames or host-specific names; CI fails if a packed file carries one.

## Pull requests

Keep the change focused and describe the before and after. Include the output of `node --test`, `node scripts/demo.mjs` and `node bench/offline.mjs` when the change can affect them. If your change alters user-visible output, update the affected document in the same pull request.

CI runs on Ubuntu and Windows with Node 22 and 24: `npm test`, the demo self-check, the offline benchmark gates, the pack allowlist and a scan that fails if a shipped file carries a machine-specific path.
