$ErrorActionPreference = "Stop"

$env:ASSET_MODE = "physical"
$env:ASSET_ID = if ($env:ASSET_ID) { $env:ASSET_ID } else { "MOTOR-01" }
$env:EDGE_SOURCE_ID = if ($env:EDGE_SOURCE_ID) { $env:EDGE_SOURCE_ID } else { "arduino-edge-01" }

Write-Host "Starting ARES in physical mode for $env:ASSET_ID on port 3210..."
npm.cmd run dev
