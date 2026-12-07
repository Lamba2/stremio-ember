# Stremio Ember installer (Windows)
# - checks Node.js 18+ and Stremio 5
# - extracts Stremio's own icon on this PC (so it can be picked as the app icon)
# - creates "Stremio Ember" shortcuts on the Desktop and in the Start menu
# Run:  powershell -ExecutionPolicy Bypass -File install.ps1

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
function Fail($msg) { Write-Host "`n  $msg`n" -ForegroundColor Red; exit 1 }

Write-Host "`nStremio Ember installer" -ForegroundColor Yellow

# Node.js
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Fail "Node.js isn't installed. Get the LTS version from https://nodejs.org and run this again." }
$major = [int]((& node -v).TrimStart('v').Split('.')[0])
if ($major -lt 18) { Fail "Node.js $major is too old. Install Node.js 18 or newer from https://nodejs.org." }
Write-Host "  Node.js $(& node -v) found"

# Stremio 5
$stremio = Join-Path $env:LOCALAPPDATA 'Programs\Stremio\stremio-shell-ng.exe'
if (-not (Test-Path $stremio)) { Fail "Stremio 5 wasn't found at $stremio. Install Stremio from https://www.stremio.com/downloads first." }
Write-Host "  Stremio found"

# Stremio's own icon -> icons\stremio.ico (extracted locally, not shipped in the repo)
try {
  Add-Type -AssemblyName System.Drawing
  $src = [System.Drawing.Icon]::ExtractAssociatedIcon($stremio).ToBitmap()
  $bmp = New-Object System.Drawing.Bitmap 256, 256
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($src, 0, 0, 256, 256); $g.Dispose()
  $tmp = Join-Path $env:TEMP 'stremio-ember-icon.png'
  $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'make-ico.ps1') -In $tmp -Out (Join-Path $root 'icons\stremio.ico') | Out-Null
  & node (Join-Path $root 'fix-ico.js') (Join-Path $root 'icons\stremio.ico') | Out-Null
  Remove-Item $tmp -ErrorAction SilentlyContinue
  Write-Host "  Stremio icon extracted"
} catch { Write-Host "  (couldn't extract Stremio's icon, skipping: $($_.Exception.Message))" -ForegroundColor DarkYellow }

# Shortcuts
$ws = New-Object -ComObject WScript.Shell
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Stremio Ember.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Stremio Ember.lnk')
)
foreach ($lnk in $targets) {
  $s = $ws.CreateShortcut($lnk)
  $s.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
  $s.Arguments = '"' + (Join-Path $root 'launch.vbs') + '"'
  $s.WorkingDirectory = $root
  $s.IconLocation = (Join-Path $root 'icons\ring.ico') + ',0'
  $s.Description = 'Stremio Ember - Stremio with plugins'
  $s.Save()
}
Write-Host "  Shortcuts created (Desktop + Start menu)"

Write-Host "`nDone. Open 'Stremio Ember' from your Desktop or Start menu." -ForegroundColor Green
Write-Host "Then open the Plugins tab in the sidebar (under Addons) to turn plugins on.`n"
