# Stremio Ember: anime title-card icon.
# Ink tile, manga speed lines, red sun, cel-shaded play button, hanko stamp with 炎.
# Renders each size at 4x and downsamples. Usage: .\icon-anime.ps1 -Out <dir>
param([string]$Out = $PSScriptRoot)
Add-Type -AssemblyName System.Drawing

function C($h, $a = 255) { [System.Drawing.Color]::FromArgb($a, [Convert]::ToInt32($h.Substring(1,2),16), [Convert]::ToInt32($h.Substring(3,2),16), [Convert]::ToInt32($h.Substring(5,2),16)) }

function RoundRect($x, $y, $w, $h, $r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90); $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90); $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure(); $p
}

function Draw($size) {
  $S = $size * 4
  $bmp = New-Object System.Drawing.Bitmap $S, $S, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'; $g.Clear([System.Drawing.Color]::Transparent)
  $u = $S / 100.0  # 1 unit = 1% of icon

  $tile = RoundRect (3*$u) (3*$u) (94*$u) (94*$u) (18*$u)
  $g.SetClip($tile)
  $g.FillPath((New-Object System.Drawing.SolidBrush (C '#14131d')), $tile)

  $cx = 50*$u; $cy = 50*$u
  # manga focus lines: thin wedges radiating from the center, seeded so it's stable
  if ($size -ge 32) {
    $rng = New-Object System.Random 7
    $lineBrush = New-Object System.Drawing.SolidBrush (C '#f3e9dc' 70)
    for ($i = 0; $i -lt 72; $i++) {
      $a = ($i / 72.0) * 2 * [Math]::PI + $rng.NextDouble() * 0.05
      $w = (0.006 + $rng.NextDouble() * 0.018)
      $r0 = (30 + $rng.NextDouble() * 12) * $u; $r1 = 80 * $u
      $pts = @(
        (New-Object System.Drawing.PointF ([float]($cx + [Math]::Cos($a) * $r0)), ([float]($cy + [Math]::Sin($a) * $r0))),
        (New-Object System.Drawing.PointF ([float]($cx + [Math]::Cos($a - $w) * $r1)), ([float]($cy + [Math]::Sin($a - $w) * $r1))),
        (New-Object System.Drawing.PointF ([float]($cx + [Math]::Cos($a + $w) * $r1)), ([float]($cy + [Math]::Sin($a + $w) * $r1)))
      )
      $g.FillPolygon($lineBrush, $pts)
    }
  }

  # sun disc with a thin offset ring
  $sunR = 31*$u
  $g.FillEllipse((New-Object System.Drawing.SolidBrush (C '#e8352b')), [float]($cx - $sunR), [float]($cy - $sunR), [float](2*$sunR), [float](2*$sunR))
  if ($size -ge 48) {
    $ringPen = New-Object System.Drawing.Pen (C '#ffb347'), ([float](1.6*$u))
    $rr = 36*$u
    $g.DrawArc($ringPen, [float]($cx - $rr), [float]($cy - $rr), [float](2*$rr), [float](2*$rr), 200, 110)
  }

  # cel-shaded play button: cream fill, hard shadow on the lower half, thick ink outline
  $tri = New-Object System.Drawing.Drawing2D.GraphicsPath
  $p1 = New-Object System.Drawing.PointF ([float](38*$u)), ([float](30*$u))
  $p2 = New-Object System.Drawing.PointF ([float](70*$u)), ([float](50*$u))
  $p3 = New-Object System.Drawing.PointF ([float](38*$u)), ([float](70*$u))
  $tri.AddPolygon(@($p1, $p2, $p3))
  $ink = New-Object System.Drawing.Pen (C '#0d0c14'), ([float]([Math]::Max(5.5*$u, 4)))
  $ink.LineJoin = 'Round'
  $g.DrawPath($ink, $tri)
  $g.FillPath((New-Object System.Drawing.SolidBrush (C '#fff4e3')), $tri)
  if ($size -ge 24) {
    $state = $g.Save(); $g.SetClip($tri, 'Intersect')
    $shadow = @(
      (New-Object System.Drawing.PointF ([float](30*$u)), ([float](56*$u))),
      (New-Object System.Drawing.PointF ([float](80*$u)), ([float](47*$u))),
      (New-Object System.Drawing.PointF ([float](80*$u)), ([float](80*$u))),
      (New-Object System.Drawing.PointF ([float](30*$u)), ([float](80*$u)))
    )
    $g.FillPolygon((New-Object System.Drawing.SolidBrush (C '#f4b98a')), $shadow)
    $g.Restore($state)
    # small specular glint, classic anime highlight
    $g.FillEllipse((New-Object System.Drawing.SolidBrush (C '#ffffff')), [float](41.5*$u), [float](36*$u), [float](3.2*$u), [float](3.2*$u))
  }

  # hanko stamp with 炎 (flame) in the bottom-right corner (unreadable below 64px)
  if ($size -ge 64) {
    $hs = 22*$u; $hx = 70*$u; $hy = 70*$u
    $stamp = RoundRect $hx $hy $hs $hs (3*$u)
    $g.FillPath((New-Object System.Drawing.SolidBrush (C '#d62839')), $stamp)
    $g.DrawPath((New-Object System.Drawing.Pen (C '#14131d'), ([float](1.4*$u))), $stamp)
    $font = New-Object System.Drawing.Font 'Yu Gothic UI', ([float](15*$u)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $fmt = New-Object System.Drawing.StringFormat; $fmt.Alignment = 'Center'; $fmt.LineAlignment = 'Center'
    $rect = New-Object System.Drawing.RectangleF ([float]$hx), ([float]($hy + 0.6*$u)), ([float]$hs), ([float]$hs)
    $g.DrawString([string][char]0x708E, $font, (New-Object System.Drawing.SolidBrush (C '#fff4e3')), $rect, $fmt)
  }

  $g.ResetClip()
  $g.DrawPath((New-Object System.Drawing.Pen (C '#ffffff' 22), ([float](0.8*$u))), $tile)
  $g.Dispose()

  # downsample 4x -> final size
  $outBmp = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g2 = [System.Drawing.Graphics]::FromImage($outBmp)
  $g2.InterpolationMode = 'HighQualityBicubic'; $g2.PixelOffsetMode = 'HighQuality'; $g2.CompositingQuality = 'HighQuality'
  $g2.DrawImage($bmp, 0, 0, $size, $size); $g2.Dispose(); $bmp.Dispose()
  $path = Join-Path $Out "ember-$size.png"
  $outBmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png); $outBmp.Dispose()
  $path
}

foreach ($s in 256, 64, 48, 32, 24, 16) { Draw $s }
