$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $root

$venvPython = Join-Path $root ".venv-edge\Scripts\python.exe"
if (Test-Path $venvPython) {
  Write-Host "Starting ARES Arduino edge bridge (.venv-edge)..." -ForegroundColor Green
  & $venvPython -m edge_bridge.serial_bridge
} else {
  Write-Host "Starting ARES Arduino edge bridge (system python)..." -ForegroundColor Yellow
  python -m edge_bridge.serial_bridge
}
