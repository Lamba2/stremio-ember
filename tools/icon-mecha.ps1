# Stremio Ember: original mecha icon.
# Flat crimson tile, white armor-plate play button with chamfered corners,
# two small pink horns, thin panel seams. No gradients, no glow.
# Usage: .\icon-mecha.ps1 -Out <dir>
param([string]$Out = $PSScriptRoot)
Add-Type -AssemblyName System.Drawing

function C($h) { [System.Drawing.Color]::FromArgb(255, [Convert]::ToInt32($h.Substring(1,2),16), [Convert]::ToInt32($h.Substring(3,2),16), [Convert]::ToInt32($h.Substring(5,2),16)) }
function P($x, $y) { New-Object System.Drawing.PointF ([float]$x), ([float]$y) }

function Draw($size) {
  $S = $size * 4; $u = $S / 100.0
  $bmp = New-Object System.Drawing.Bitmap $S, $S, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.Clear([System.Drawing.Color]::Transparent)

  # tile: crimson, rounded
  $t = New-Object System.Drawing.Drawing2D.GraphicsPath; $r = 18*$u; $d = 2*$r; $o = 3*$u; $w = 94*$u
  $t.AddArc($o, $o, $d, $d, 180, 90); $t.AddArc($o+$w-$d, $o, $d, $d, 270, 90)
  $t.AddArc($o+$w-$d, $o+$w-$d, $d, $d, 0, 90); $t.AddArc($o, $o+$w-$d, $d, $d, 90, 90); $t.CloseFigure()
  $g.FillPath((New-Object System.Drawing.SolidBrush (C '#b5102a')), $t)
  $g.SetClip($t)
  # darker lower band, like a split armor panel
  $g.FillPolygon((New-Object System.Drawing.SolidBrush (C '#8e0c22')), @((P 0 (74*$u)), (P (100*$u) (62*$u)), (P (100*$u) (100*$u)), (P 0 (100*$u))))

  # horns: two short curved spikes rising off the play button's top edge
  $hornBrush = New-Object System.Drawing.SolidBrush (C '#ff7aa8')
  foreach ($h in @(@(39, 36, -1), @(51, 42, 1))) {
    $bx = $h[0]*$u; $by = $h[1]*$u
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $p.AddBezier((P ($bx - 4*$u) $by), (P ($bx - 4*$u) ($by - 9*$u)), (P ($bx - 1*$u) ($by - 15*$u)), (P ($bx + 3*$u) ($by - 19*$u)))
    $p.AddBezier((P ($bx + 3*$u) ($by - 19*$u)), (P ($bx + 2*$u) ($by - 12*$u)), (P ($bx + 5*$u) ($by - 6*$u)), (P ($bx + 5*$u) ($by + 1*$u)))
    $p.CloseFigure()
    if ($size -ge 24) { $g.FillPath($hornBrush, $p) }
  }

  # play button as an armor plate: triangle with chamfered (cut) corners
  $plate = @(
    (P (31*$u) (36*$u)), (P (34*$u) (31*$u)),   # top-left chamfer
    (P (76*$u) (51*$u)), (P (76*$u) (55*$u)),   # nose chamfer
    (P (34*$u) (75*$u)), (P (31*$u) (70*$u))    # bottom-left chamfer
  )
  $g.FillPolygon((New-Object System.Drawing.SolidBrush (C '#f7f3ee')), $plate)

  # red visor slit across the plate, like a mecha's eye line
  if ($size -ge 32) {
    $g.FillPolygon((New-Object System.Drawing.SolidBrush (C '#d0122f')), @((P (42*$u) (46*$u)), (P (64*$u) (50*$u)), (P (64*$u) (52*$u)), (P (42*$u) (52*$u))))
  }
  $g.Dispose()

  $outBmp = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g2 = [System.Drawing.Graphics]::FromImage($outBmp)
  $g2.InterpolationMode = 'HighQualityBicubic'; $g2.PixelOffsetMode = 'HighQuality'
  $g2.DrawImage($bmp, 0, 0, $size, $size); $g2.Dispose(); $bmp.Dispose()
  $path = Join-Path $Out "ember-$size.png"
  $outBmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png); $outBmp.Dispose()
}

foreach ($s in 256, 64, 48, 32, 24, 16) { Draw $s }
