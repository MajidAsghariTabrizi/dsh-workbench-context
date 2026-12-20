## What changes

<!-- One paragraph: the before and the after. -->

## Why

<!-- The missed caller, wrong answer, or limitation this fixes. A link to the issue is fine. -->

## How it was verified

- [ ] `node --test` passes (paste the summary line)
- [ ] `node scripts/demo.mjs` exits 0, or the change does not touch it
- [ ] `node bench/offline.mjs` gates still pass, or the change cannot affect retrieval
- [ ] a bug fix has a failing test added first (`FAILING FIRST: ...`)

## Honesty checks

- [ ] no assertion, grader or fixture was weakened to make a check pass
- [ ] no timings added to compared output
- [ ] no machine paths, credentials or private code added
- [ ] user-visible output changes are reflected in the docs in this same pull request
