# Install walkthrough

Every step shows the command and what you should observe. Tested on Windows with DSH 0.1.0-rc.7 in an isolated
`DSH_HOME`; the same steps apply to any profile that provides the `tools` and `fs` services (every profile built
from `@deepseek-ai/dsh-base`).

## 0. Get the tarball

```sh
npm pack --pack-destination dist          # -> dist/dsh-workbench-context-0.1.0.tgz
```
Observed on the development machine: packing is deterministic — two consecutive packs of the same commit produced the
same SHA-256. Record the hash of the tarball you built (`Get-FileHash dist/dsh-workbench-context-0.1.0.tgz`). The exact
tarball that passed the lifecycle and end-to-end tests is recorded with its hash in the maintainer evidence report.

The package ships `lib/`, `docs/` and the top-level documents only. `scripts/` and `examples/` stay in the repository, so
run the commands below from a clone.

## 1. Install into the profile

```sh
dsh plugin --profile headless add ./dist/dsh-workbench-context-0.1.0.tgz
```
Expected: pnpm output ending with `+ dsh-workbench-context 0.1.0` (359 ms observed). This command only forwards to pnpm; it
does **not** register the bundle.

## 2. Register the bundle

Edit `$DSH_HOME/profiles/headless/package.json` and append `"dsh-workbench-context"` to `dsh.profile.bundles`:

```json
{ "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-headless", "dsh-workbench-context"] } } }
```
⚠️ On Windows PowerShell 5.1, `Set-Content -Encoding utf8` writes a BOM and the host fails with
`SyntaxError: Unexpected token`. Save the file as UTF-8 **without** BOM (VS Code "UTF-8", or
`[System.IO.File]::WriteAllText(path, text, [System.Text.UTF8Encoding]::new(`false))`).

## 3. Verify the composed profile

```sh
dsh --profile headless --dump-config | Select-String -Context 0,9 '== dsh-workbench-context'   # PowerShell
```
Expected (observed):

```yaml
# == dsh-workbench-context
- id: dsh-workbench-context
  name: dsh-workbench-context
  inject:
    - tools
    - fs
  config:
    enabled: true
    useLsp: true
    maxFiles: 8
    maxBytes: 6000
    maxElapsedMs: 4000
    timeoutMs: 20000
```

## 4. Use it

In any session of that profile the model can call `workbench_context`. To watch it happen without spending
tokens, run the scripted end-to-end test (real CLI, mock model):

```sh
node scripts/e2e-mock.mjs <DSH_HOME> --out evidence
```
Expected: `"pass":true` with 11 checks, including the real tool result (definition path and line, callers, plan).

The script finds the host version under test through `npm root -g`. If `dsh` is installed somewhere else, pass
`--dsh-root <the node_modules directory that holds @deepseek-ai/dsh>` or set `DSH_GLOBAL_ROOT`; if it cannot find the
host it stops with exit code 2 and names the three ways to point it at one.

## 5. Remove

```sh
dsh plugin --profile headless remove dsh-workbench-context
# then delete the "dsh-workbench-context" entry from dsh.profile.bundles (same file as step 2)
dsh --profile headless --dump-config | Select-String 'id: dsh-workbench-context'    # -> no output
```
Observed: the plugin row disappears from the composed profile; `node_modules/dsh-workbench-context` is gone; the home
directory and the global npm root are byte-identical before and after (5 sentinel hashes).

## Automated version of this walkthrough

`scripts/smoke-isolated.ps1 -DshHome <isolated-dir> -Profile headless` performs steps 0–5 (including re-install)
inside a disposable `DSH_HOME` and fails on the first mismatch. Pass `-DshBin <path/to/dsh/lib/bin.js>` to exercise a
different host version without touching the global install.
