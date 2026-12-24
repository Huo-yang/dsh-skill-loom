# Run in a separate PowerShell process so DSH_HOME only applies to the benchmark.
param(
  [ValidateSet(100, 500, 1000, 5000)][int]$Count = 1000,
  [ValidateRange(1024, 65535)][int]$Port = 3099
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
try {
  $env:LOOM_BENCH_ROOT = Join-Path $repo '.local/loom-bench'
  $env:DSH_HOME = Join-Path $env:LOOM_BENCH_ROOT "web-$Count"
  $env:DSH_AGENTS_HOME = Join-Path $env:DSH_HOME 'agents'
  node scripts/bench-fixtures.mjs $Count
  if ($LASTEXITCODE) { throw 'Fixture generation failed' }
  $package = npm pack --pack-destination $env:DSH_HOME --json | ConvertFrom-Json
  if ($LASTEXITCODE) { throw 'Package creation failed' }
  $archive = Join-Path $env:DSH_HOME $package.filename
  # Give each local build a unique URL so pnpm cannot reuse an older same-version tarball.
  $digest = (Get-FileHash -LiteralPath $archive).Hash.Substring(0, 16)
  $build = Join-Path $env:DSH_HOME "skill-loom-$digest.tgz"
  Copy-Item -LiteralPath $archive -Destination $build -Force
  dsh plugin --profile web add $build
  if ($LASTEXITCODE) { throw 'Isolated plugin installation failed' }
  # Keep the stock Web preset's per-agent filesystem discovery. Older
  # benchmark profiles also mounted the same directory globally.
  $patch = Join-Path $env:DSH_HOME 'profiles/web/cordis.patch.yml'
  $text = Get-Content -LiteralPath $patch -Raw
  $legacy = '(?m)^- id: skill-filesystem\r?\n  disabled: false\r?\n  config:\r?\n    providerName: loom-bench-files\s*$'
  if ($text -match $legacy) {
    ($text -replace $legacy, "- id: skill-filesystem`n  disabled: true") | Set-Content -LiteralPath $patch -Encoding utf8
  }
  Set-Location -LiteralPath $env:DSH_HOME
  $log = Join-Path $env:DSH_HOME 'server.log'
  dsh web --host 127.0.0.1 --port $Port --no-open | Tee-Object -FilePath $log
  if ($LASTEXITCODE) { throw 'DSH Web stopped with an error' }
} finally {
  Pop-Location
}
