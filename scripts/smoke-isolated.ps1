param(
  [Parameter(Mandatory)] [string] $DshHome,
  [string] $Profile = 'wb-smoke',
  [switch] $SkipPack,
  # Optional: run another host version without touching the global install, e.g. a pnpm-installed
  # copy: -DshBin <dir>/node_modules/@deepseek-ai/dsh/lib/bin.js
  [string] $DshBin
)
# Reproducible lifecycle smoke test for the dsh-workbench-context bundle in an ISOLATED DSH_HOME.
# Steps: pack -> add -> register in the profile's bundle list -> dump-config -> boot -> remove -> verify -> reinstall -> verify.
# The real home (~/.dsh) and the global npm root are hashed before and after; they must not change.
$ErrorActionPreference = 'Continue'
$startLocation = Get-Location   # restored on exit: the script changes directory while installing
$repo = Split-Path -Parent $PSScriptRoot
# Windows PowerShell 5.1 'Set-Content -Encoding utf8' writes a BOM; DSH's JSON parser rejects it.
function Write-NoBom($path, $text) { [System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding $false)) }
$prof = Join-Path $DshHome "profiles\$Profile"
if (-not (Test-Path (Join-Path $prof 'package.json'))) { Write-Error "profile not found: $prof"; exit 2 }
$realHome = Join-Path $HOME '.dsh'
$sentinels = @("$realHome\cordis.patch.yml", "$realHome\profiles\web\package.json", "$realHome\profiles\web\cordis.patch.yml", "$realHome\profiles\headless\package.json")
function Snapshot {
  $h = @{}
  foreach ($s in $sentinels) { if (Test-Path $s) { $h[$s] = (Get-FileHash $s -Algorithm SHA256).Hash } }
  $h['npm -g'] = ((npm ls -g --depth=0 2>$null | Out-String) -replace '\s+', ' ')
  return $h
}
$before = Snapshot
# Match the plugin ROW, never a path that happens to contain the package name.
function Invoke-Dsh { if ($DshBin) { & node $DshBin @args } else { & dsh @args } }
$rowRe = '(?m)^\s*-?\s*id: dsh-workbench-context\s*$|(?m)^\s*name: dsh-workbench-context\s*$'
$results = [System.Collections.Generic.List[string]]::new()
function Step($name, $ok, $detail) { $line = ('[{0}] {1} — {2}' -f ($(if ($ok) { 'PASS' } else { 'FAIL' })), $name, $detail); $results.Add($line); Write-Output $line; if (-not $ok) { $script:failures++ } }
$script:failures = 0

Set-Location $repo
if (-not $SkipPack) {
  New-Item -ItemType Directory -Path (Join-Path $repo 'dist') -Force | Out-Null
  $pack = npm pack --pack-destination dist --json 2>$null | Out-String | ConvertFrom-Json
  if (-not $pack -or -not $pack[0].filename) { Write-Error ('npm pack produced no result: ' + ($pack | Out-String)); exit 3 }
  $tgz = Join-Path $repo ('dist\' + $pack[0].filename)
} else { $tgz = (Get-ChildItem (Join-Path $repo 'dist') -Filter 'dsh-workbench-context-*.tgz' | Select-Object -First 1).FullName }
$sha = (Get-FileHash $tgz -Algorithm SHA256).Hash.ToLower()
Step 'pack' (Test-Path $tgz) "$tgz sha256=$sha"

$env:DSH_HOME = $DshHome
# Enter the profile directory for real: a short (8.3) temp path can defeat Set-Location, and a silent failure here
# would run the package manager in the repository instead of in the isolated home.
Set-Location -LiteralPath $prof
if (-not (Test-Path (Join-Path (Get-Location).Path 'package.json'))) { Write-Error ('cannot enter profile directory: ' + $prof + ' (cwd is ' + (Get-Location).Path + ')'); exit 4 }
# Install through the documented command (`dsh plugin add` forwards to pnpm inside the profile directory, which is
# what puts node_modules next to the profile manifest). A re-packed tarball with the same file: spec is treated as
# up to date, so always remove first.
Invoke-Dsh plugin --profile $Profile remove dsh-workbench-context 2>&1 | Out-Null
$add = Invoke-Dsh plugin --profile $Profile add $tgz 2>&1 | Out-String
$addExit = $LASTEXITCODE
Step 'install (dsh plugin add)' ($addExit -eq 0) ('exit=' + $addExit + ' ' + (($add -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 2) -join ' | '))
if (-not (Test-Path (Join-Path $prof 'node_modules/dsh-workbench-context/package.json'))) { Step 'install landed in the profile node_modules' $false ('missing ' + (Join-Path $prof 'node_modules/dsh-workbench-context/package.json')) }

# Register in the profile's bundle list (dsh plugin add does not do this).
$pj = Get-Content (Join-Path $prof 'package.json') -Raw | ConvertFrom-Json
if (-not $pj.dsh.profile.bundles.Contains('dsh-workbench-context')) { $pj.dsh.profile.bundles = @($pj.dsh.profile.bundles) + 'dsh-workbench-context'; Write-NoBom (Join-Path $prof 'package.json') ($pj | ConvertTo-Json -Depth 10) }
Step 'bundle list' ((Get-Content (Join-Path $prof 'package.json') -Raw) -match 'dsh-workbench-context') 'dsh.profile.bundles contains dsh-workbench-context'

$dump = Invoke-Dsh --profile $Profile --dump-config 2>&1 | Out-String
Step 'dump-config lists the plugin' ($dump -match $rowRe) (($dump -split "`n" | Where-Object { $_ -match 'workbench' } | Select-Object -First 3) -join ' | ')
Step 'dump-config carries the tool config' ($dump -match 'maxFiles') 'config block present'

$boot = Invoke-Dsh --profile $Profile 'Reply with the single word OK.' 2>&1 | Out-String
$bootErr = ($boot -split "`n" | Where-Object { $_ -match 'Error|error|skipping|aborted' } | Select-Object -First 4) -join ' | '
# A boot that died in the plugin tree or its services is a FAIL even when a model is not configured:
# the step only passes when no boot-failure signature appears AND the run reached the model step.
$bootFail = 'plugin tree failed to load|plugins? failed to load|requires the Cordis HMR service|cannot get property|JsonSchemaError|returned invalid output|is incompatible with dsh|skipping profile bundle|owner disposed during setup'
$reachedModel = [bool]($boot -match '(?i)model|api[ _-]?key|credential|provider|unauthorized|401|fetch failed|ENOTFOUND|ECONNREFUSED|mock|Reply|OK')
Step 'boot loads the whole plugin tree (any failure is the model step, never a plugin)' ((-not ($boot -match $bootFail)) -and $reachedModel) "reachedModel=$reachedModel observed: $bootErr"

$rm = Invoke-Dsh plugin --profile $Profile remove dsh-workbench-context 2>&1 | Out-String
$pj = Get-Content (Join-Path $prof 'package.json') -Raw | ConvertFrom-Json
$pj.dsh.profile.bundles = @($pj.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-workbench-context' })
Write-NoBom (Join-Path $prof 'package.json') ($pj | ConvertTo-Json -Depth 10)
$dump2 = Invoke-Dsh --profile $Profile --dump-config 2>&1 | Out-String
Step 'remove: plugin gone from the composed profile' (-not ($dump2 -match $rowRe)) 'dump-config no longer lists dsh-workbench-context'

Invoke-Dsh plugin --profile $Profile remove dsh-workbench-context 2>&1 | Out-Null
$add2 = Invoke-Dsh plugin --profile $Profile add $tgz 2>&1 | Out-String
$pj = Get-Content (Join-Path $prof 'package.json') -Raw | ConvertFrom-Json
$pj.dsh.profile.bundles = @($pj.dsh.profile.bundles) + 'dsh-workbench-context'
Write-NoBom (Join-Path $prof 'package.json') ($pj | ConvertTo-Json -Depth 10)
$dump3 = Invoke-Dsh --profile $Profile --dump-config 2>&1 | Out-String
Step 'reinstall: plugin listed again' ($dump3 -match $rowRe) 'dump-config lists dsh-workbench-context'

$after = Snapshot
$changed = @()
foreach ($k in $before.Keys) { if ($before[$k] -ne $after[$k]) { $changed += $k } }
Step 'sentinels: real home and global npm root unchanged' ($changed.Count -eq 0) ($(if ($changed.Count) { 'CHANGED: ' + ($changed -join ', ') } else { ($sentinels.Count + 1).ToString() + ' sentinel hashes identical' }))

Write-Output ("RESULT: " + $(if ($script:failures -eq 0) { 'PASS' } else { "FAIL ($script:failures)" }) + " tgz=" + (Split-Path $tgz -Leaf) + " sha256=" + $sha)
Set-Location $startLocation

# Machine-readable result: verification reads this file rather than console text.
$summary = [ordered]@{ pass = ($script:failures -eq 0); failedSteps = $script:failures; tgz = (Split-Path $tgz -Leaf); sha256 = $sha; generatedAt = (Get-Date).ToUniversalTime().ToString('o'); dshBin = $DshBin; steps = @($results) }
Write-NoBom (Join-Path $DshHome 'smoke-result.json') ($summary | ConvertTo-Json -Depth 4)
if ($script:failures -gt 0) { exit 1 }
