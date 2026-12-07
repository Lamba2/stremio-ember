# Turns any image (png/jpg/gif/bmp/ico) into a Windows .ico with sizes 256..16.
# The image is center-cropped to a square. All entries are written as PNG here;
# fix-ico.js then converts the small ones to bitmaps (Windows needs that for title bar / taskbar).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File make-ico.ps1 -In <image> -Out <file.ico>
param([Parameter(Mandatory)][string]$In, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

if ([IO.Path]::GetExtension($In) -eq '.ico') {
  $icon = New-Object System.Drawing.Icon($In, 256, 256)
  $src = $icon.ToBitmap()
} else {
  $src = [System.Drawing.Image]::FromFile($In)
}

# center square crop
$side = [Math]::Min($src.Width, $src.Height)
$cropX = [int](($src.Width - $side) / 2); $cropY = [int](($src.Height - $side) / 2)

$sizes = 256, 64, 48, 32, 24, 16
$pngs = foreach ($s in $sizes) {
  $bmp = New-Object System.Drawing.Bitmap $s, $s, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = 'HighQualityBicubic'; $g.PixelOffsetMode = 'HighQuality'; $g.SmoothingMode = 'HighQuality'
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.DrawImage($src, (New-Object System.Drawing.Rectangle 0, 0, $s, $s), $cropX, $cropY, $side, $side, [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  $ms = New-Object IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  ,$ms.ToArray()
}
$src.Dispose()

$fs = [IO.File]::Create($Out); $w = New-Object IO.BinaryWriter $fs
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $b = if ($s -ge 256) { 0 } else { $s }
  $w.Write([byte]$b); $w.Write([byte]$b); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$pngs[$i].Length); $w.Write([uint32]$offset)
  $offset += $pngs[$i].Length
}
foreach ($p in $pngs) { $w.Write($p) }
$w.Close()
Write-Output "ok"
