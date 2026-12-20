param(
  [Parameter(Mandatory)] [string] $DshHome,
  [string] $Profile = 'wb-smoke',
  [switch] $SkipPack,
  # Optional: run another host version without touching the global install, e.g. a pnpm-installed
  # copy: -DshBin <dir>/node_modules/@deepseek-ai/dsh/lib/bin.js
  [string] $DshBin
)
# Reproducible lifecycle smoke test for the dsh-workbench bundle in an ISOLATED DSH_HOME.
# Steps: pack -> add -> register in the profile's bundle list -> dump-config -> boot -> remove -> verify -> reinstall -> verify.
# The real home (~/.dsh) and the global npm root are hashed before and after; they must not change.
$ErrorActionPreference = 'Continue'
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
$rowRe = '(?m)^\s*-?\s*id: dsh-workbench\s*$|(?m)^\s*name: dsh-workbench\s*$'
function Step($name, $ok, $detail) { $line = ('[{0}] {1} — {2}' -f ($(if ($ok) { 'PASS' } else { 'FAIL' })), $name, $detail); $results.Add($line); Write-Output $line; if (-not $ok) { $script:failures++ } }
$script:failures = 0

Set-Location $repo
if (-not $SkipPack) {
  New-Item -ItemType Directory -Path (Join-Path $repo 'dist') -Force | Out-Null
  $pack = npm pack --pack-destination dist --json 2>$null | Out-String | ConvertFrom-Json
  if (-not $pack -or -not $pack[0].filename) { Write-Error ('npm pack produced no result: ' + ($pack | Out-String)); exit 3 }
  $tgz = Join-Path $repo ('dist\' + $pack[0].filename)
} else { $tgz = (Get-ChildItem (Join-Path $repo 'dist') -Filter 'dsh-workbench-*.tgz' | Select-Object -First 1).FullName }
$sha = (Get-FileHash $tgz -Algorithm SHA256).Hash.ToLower()
Step 'pack' (Test-Path $tgz) "$tgz sha256=$sha"

$env:DSH_HOME = $DshHome
Set-Location $prof
$add = pnpm add --ignore-scripts --registry https://registry.npmjs.org/ $tgz 2>&1 | Out-String
$addExit = $LASTEXITCODE
Step 'pnpm add (what dsh plugin add forwards to)' ($addExit -eq 0) ('exit=' + $addExit + ' ' + (($add -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 2) -join ' | '))

# Register in the profile's bundle list (dsh plugin add does not do this).
$pj = Get-Content (Join-Path $prof 'package.json') -Raw | ConvertFrom-Json
if (-not $pj.dsh.profile.bundles.Contains('dsh-workbench')) { $pj.dsh.profile.bundles = @($pj.dsh.profile.bundles) + 'dsh-workbench'; Write-NoBom (Join-Path $prof 'package.json') ($pj | ConvertTo-Json -Depth 10) }
Step 'bundle list' ((Get-Content (Join-Path $prof 'package.json') -Raw) -match 'dsh-workbench') 'dsh.profile.bundles contains dsh-workbench'

$dump = Invoke-Dsh --profile $Profile --dump-config 2>&1 | Out-String
Step 'dump-config lists the plugin' ($dump -match $rowRe) (($dump -split "`n" | Where-Object { $_ -match 'workbench' } | Select-Object -First 3) -join ' | ')
Step 'dump-config carries the tool config' ($dump -match 'maxFiles') 'config block present'

$boot = Invoke-Dsh --profile $Profile 'Reply with the single word OK.' 2>&1 | Out-String
$bootErr = ($boot -split "`n" | Where-Object { $_ -match 'workbench|Error|error' } | Select-Object -First 4) -join ' | '
Step 'boot loads the whole plugin tree (failure, if any, is the model step, not a plugin)' (-not ($boot -match 'plugin tree failed to load|dsh-workbench.*(error|Error|failed)')) "observed: $bootErr"

$rm = pnpm remove dsh-workbench 2>&1 | Out-String
$pj = Get-Content (Join-Path $prof 'package.json') -Raw | ConvertFrom-Json
$pj.dsh.profile.bundles = @($pj.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-workbench' })
Write-NoBom (Join-Path $prof 'package.json') ($pj | ConvertTo-Json -Depth 10)
$dump2 = Invoke-Dsh --profile $Profile --dump-config 2>&1 | Out-String
Step 'remove: plugin gone from the composed profile' (-not ($dump2 -match $rowRe)) 'dump-config no longer lists dsh-workbench'

$add2 = pnpm add --ignore-scripts --registry https://registry.npmjs.org/ $tgz 2>&1 | Out-String
$pj = Get-Content (Join-Path $prof 'package.json') -Raw | ConvertFrom-Json
$pj.dsh.profile.bundles = @($pj.dsh.profile.bundles) + 'dsh-workbench'
Write-NoBom (Join-Path $prof 'package.json') ($pj | ConvertTo-Json -Depth 10)
$dump3 = Invoke-Dsh --profile $Profile --dump-config 2>&1 | Out-String
Step 'reinstall: plugin listed again' ($dump3 -match $rowRe) 'dump-config lists dsh-workbench'

$after = Snapshot
$changed = @()
foreach ($k in $before.Keys) { if ($before[$k] -ne $after[$k]) { $changed += $k } }
Step 'sentinels: real home and global npm root unchanged' ($changed.Count -eq 0) ($(if ($changed.Count) { 'CHANGED: ' + ($changed -join ', ') } else { ($sentinels.Count + 1).ToString() + ' sentinel hashes identical' }))

Write-Output ("RESULT: " + $(if ($script:failures -eq 0) { 'PASS' } else { "FAIL ($script:failures)" }) + " tgz=" + (Split-Path $tgz -Leaf) + " sha256=" + $sha)
if ($script:failures -gt 0) { exit 1 }
$results = [System.Collections.Generic.List[string]]::new()
function Step($name, $ok, $detail) { $line = ('[{0}] {1} — {2}' -f ($(if ($ok) { 'PASS' } else { 'FAIL' })), $name, $detail); $results.Add($line); Write-Output $line; if (-not $ok) { $script:failures++ } }
$script:failures = 0

Set-Location $repo
if (-not $SkipPack) {
  New-Item -ItemType Directory -Path (Join-Path $repo 'dist') -Force | Out-Null
  $pack = npm pack --pack-destination dist --json 2>$null | Out-String | ConvertFrom-Json
  if (-not $pack -or -not $pack[0].filename) { Write-Error ('npm pack produced no result: ' + ($pack | Out-String)); exit 3 }
  $tgz = Join-Path $repo ('dist\' + $pack[0].filename)
} else { $tgz = (Get-ChildItem (Join-Path $repo 'dist') -Filter 'dsh-workbench-*.tgz' | Select-Object -First 1).FullName }
$sha = (Get-FileHash $tgz -Algorithm SHA256).Hash.ToLower()
Step 'pack' (Test-Path $tgz) "$tgz sha256=$sha"

$env:DSH_HOME = $DshHome
Set-Location $prof
$add = pnpm add --ignore-scripts --registry https://registry.npmjs.org/ $tgz 2>&1 | Out-String
$addExit = $LASTEXITCODE
Step 'pnpm add (what dsh plugin add forwards to)' ($addExit -eq 0) ('exit=' + $addExit + ' ' + (($add -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 2) -join ' | '))

# Register in the profile's bundle list (dsh plugin add does not do this).
$pj = Get-Content (Join-Path $prof 'package.json') -Raw | ConvertFrom-Json
if (-not $pj.dsh.profile.bundles.Contains('dsh-workbench')) { $pj.dsh.profile.bundles = @($pj.dsh.profile.bundles) + 'dsh-workbench'; Write-NoBom (Join-Path $prof 'package.json') ($pj | ConvertTo-Json -Depth 10) }
Step 'bundle list' ((Get-Content (Join-Path $prof 'package.json') -Raw) -match 'dsh-workbench') 'dsh.profile.bundles contains dsh-workbench'

$dump = Invoke-Dsh --profile $Profile --dump-config 2>&1 | Out-String
Step 'dump-config lists the plugin' ($dump -match $rowRe) (($dump -split "`n" | Where-Object { $_ -match 'workbench' } | Select-Object -First 3) -join ' | ')
Step 'dump-config carries the tool config' ($dump -match 'maxFiles') 'config block present'

$boot = Invoke-Dsh --profile $Profile 'Reply with the single word OK.' 2>&1 | Out-String
$bootErr = ($boot -split "`n" | Where-Object { $_ -match 'workbench|Error|error' } | Select-Object -First 4) -join ' | '
Step 'boot loads the whole plugin tree (failure, if any, is the model step, not a plugin)' (-not ($boot -match 'plugin tree failed to load|dsh-workbench.*(error|Error|failed)')) "observed: $bootErr"

$rm = pnpm remove dsh-workbench 2>&1 | Out-String
$pj = Get-Content (Join-Path $prof 'package.json') -Raw | ConvertFrom-Json
$pj.dsh.profile.bundles = @($pj.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-workbench' })
Write-NoBom (Join-Path $prof 'package.json') ($pj | ConvertTo-Json -Depth 10)
$dump2 = Invoke-Dsh --profile $Profile --dump-config 2>&1 | Out-String
Step 'remove: plugin gone from the composed profile' (-not ($dump2 -match $rowRe)) 'dump-config no longer lists dsh-workbench'

$add2 = pnpm add --ignore-scripts --registry https://registry.npmjs.org/ $tgz 2>&1 | Out-String
$pj = Get-Content (Join-Path $prof 'package.json') -Raw | ConvertFrom-Json
$pj.dsh.profile.bundles = @($pj.dsh.profile.bundles) + 'dsh-workbench'
Write-NoBom (Join-Path $prof 'package.json') ($pj | ConvertTo-Json -Depth 10)
$dump3 = Invoke-Dsh --profile $Profile --dump-config 2>&1 | Out-String
Step 'reinstall: plugin listed again' ($dump3 -match $rowRe) 'dump-config lists dsh-workbench'

$after = Snapshot
$changed = @()
foreach ($k in $before.Keys) { if ($before[$k] -ne $after[$k]) { $changed += $k } }
Step 'sentinels: real home and global npm root unchanged' ($changed.Count -eq 0) ($(if ($changed.Count) { 'CHANGED: ' + ($changed -join ', ') } else { ($sentinels.Count + 1).ToString() + ' sentinel hashes identical' }))

Write-Output ("RESULT: " + $(if ($script:failures -eq 0) { 'PASS' } else { "FAIL ($script:failures)" }) + " tgz=" + (Split-Path $tgz -Leaf) + " sha256=" + $sha)
if ($script:failures -gt 0) { exit 1 }