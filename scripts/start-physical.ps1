$ErrorActionPreference = "Stop"

# Load .env.local into this shell if present (Next.js reads it too, but the checks below need the values now).
$envFile = Join-Path $PSScriptRoot "..\.env.local"
if (Test-Path $envFile) {
  Get-Content $envFile | ForEach-Object {
    if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$' -and -not $_.StartsWith('#')) {
      $name = $matches[1]; $value = $matches[2].Trim().Trim('"').Trim("'")
      if ($value -ne '' -and -not (Test-Path "env:$name")) { Set-Item -Path "env:$name" -Value $value }
    }
  }
}

$env:ASSET_MODE = "physical"
$env:ASSET_ID = if ($env:ASSET_ID) { $env:ASSET_ID } else { "MOTOR-01" }
$env:EDGE_SOURCE_ID = if ($env:EDGE_SOURCE_ID) { $env:EDGE_SOURCE_ID } else { "arduino-edge-01" }

# Physical mode fails closed: without real edge secrets ARES ingests telemetry but never dispatches to the motor.
$missing = @()
foreach ($name in @("ARES_EDGE_SIGNING_KEY", "ARES_EDGE_API_TOKEN", "ARES_CONTROL_SIGNING_KEY")) {
  if (-not (Get-Item -Path "env:$name" -ErrorAction SilentlyContinue) -or -not (Get-Item -Path "env:$name").Value) { $missing += $name }
}
if ($missing.Count -gt 0) {
  Write-Host "Missing secrets: $($missing -join ', ')" -ForegroundColor Red
  Write-Host "Generate values with:  node -e `"console.log(require('crypto').randomBytes(32).toString('hex'))`""
  Write-Host "Put them in .env.local (see .env.example) and export the same ARES_EDGE_* values in the bridge shell."
  Write-Host "ARES will start, but actuation stays disabled until they are set." -ForegroundColor Yellow
}

Write-Host "Starting ARES in physical mode for $env:ASSET_ID on http://127.0.0.1:3210 (edge source $env:EDGE_SOURCE_ID)..."
npm.cmd run dev
