# Draft: "Show Your Plugins!" discussion post

Status: **draft — not posted.** Posting is an external publication and needs the owner's approval.

---

## dsh-workbench-context — bounded, ranked code context for a symbol change (opt-in bundle)

**What it does.** One read-only tool, `workbench_context`. Give it a file and a symbol (or a position) and it
returns, inside a strict file/byte budget: the ranked definition, the callers that will break — including aliased
cross-package imports through re-export barrels — the covering tests, the same-name declarations it deliberately
excluded, and a verification plan that honestly says `planned`. TypeScript/JavaScript, Python and Go. Optional
semantic upgrade through the host `lsp` service with a static fallback.

**Why.** We measured a navigation selector that spent its budget in traversal order before ranking: under an
8-file cap it recalled 17 % of the required files and disclosed distractors in 27 % of queries. Ranking first and
budgeting after, on the same targets: 100 % recall, 0 distractors, 681 bytes on average.

**Contract.** Fully declared output schema (one shape for results and errors), no lifecycle scripts, ships only
`lib/` and docs. Tested on 0.1.0-rc.7 and 0.3.0-rc.4: lifecycle in an isolated `DSH_HOME` and a spend-free
end-to-end run with the mock LLM server. `engines.dsh` lists only those two versions.

**Install.** `dsh plugin --profile <p> add ./dsh-workbench-context-<version>.tgz`, then add `"dsh-workbench-context"` to
`dsh.profile.bundles` in the profile's `package.json`. Remove with `dsh plugin --profile <p> remove dsh-workbench-context`
and deleting that entry. Nothing else is touched.

**Limits.** Static analysis is pattern based, not a type checker; budgets are bytes (token count is an estimate,
labelled as such); the plan is text, never executed. Model-utility gains are not claimed — a live paired
protocol is specified in the PR and awaits an authorized run.

Repo and PR: *(links added after the owner decides on the remote)* · License: MIT · Feedback welcome, especially
on the compatibility matrix for the ten legacy Workbench operations.
