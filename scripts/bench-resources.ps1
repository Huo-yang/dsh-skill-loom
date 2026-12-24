# Sample the actual isolated DSH process separately from the Edge renderer.
param(
  [ValidateSet(100, 500, 1000, 5000)][int]$Count = 1000,
  [ValidateRange(1, 20)][int]$Rate = 4
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$root = Join-Path $repo '.local/loom-bench'
$log = Join-Path $root "web-$Count/server.log"
$address = Select-String -LiteralPath $log -Pattern 'http://127\.0\.0\.1:(\d+)/\?token=' | Select-Object -Last 1
if (-not $address) { throw 'Start the benchmark Web server first' }
$port = [int]$address.Matches[0].Groups[1].Value
$listener = Get-NetTCPConnection -State Listen -LocalPort $port -LocalAddress '127.0.0.1'
$hostProcess = Get-Process -Id $listener.OwningProcess
function Get-LoomHostSample {
  $hostProcess.Refresh()
  [PSCustomObject]@{
    CpuMs = $hostProcess.TotalProcessorTime.TotalMilliseconds
    ResidentMiB = [Math]::Round($hostProcess.WorkingSet64 / 1MB, 1)
    PrivateMiB = [Math]::Round($hostProcess.PrivateMemorySize64 / 1MB, 1)
    Handles = $hostProcess.HandleCount
  }
}
$previous = Get-LoomHostSample
$env:LOOM_BENCH_ROOT = $root
node (Join-Path $PSScriptRoot 'bench-browser.mjs') $Count $Rate 2>&1 | ForEach-Object {
  $line = "$_" -replace 'token=\S+', '[redacted]'
  if ($line.StartsWith('{')) {
    $current = Get-LoomHostSample
    $sample = $line | ConvertFrom-Json
    if ($sample.starting) {
      $previous = $current
      return
    }
    $sample | Add-Member -NotePropertyMembers @{
      hostCpuMs = [Math]::Round($current.CpuMs - $previous.CpuMs, 1)
      hostResidentMiB = $current.ResidentMiB
      hostPrivateMiB = $current.PrivateMiB
      hostHandles = $current.Handles
    }
    $sample | ConvertTo-Json -Compress
    $previous = $current
  } else { Write-Output $line }
}
exit $LASTEXITCODE
