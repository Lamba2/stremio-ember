# Stremio Ember uninstaller: removes the shortcuts and stops the background proxy.
# Your normal Stremio is never touched. Delete this folder afterwards to remove everything
# (including data\, which holds your settings and MAL login).
# Run:  powershell -ExecutionPolicy Bypass -File uninstall.ps1

foreach ($lnk in @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Stremio Ember.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Stremio Ember.lnk')
)) { if (Test-Path $lnk) { Remove-Item $lnk; Write-Host "Removed $lnk" } }

$me = [regex]::Escape((Join-Path $PSScriptRoot 'server.js'))
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match $me } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host "Stopped the Stremio Ember proxy" }

Write-Host "`nDone. You can now delete this folder: $PSScriptRoot"
