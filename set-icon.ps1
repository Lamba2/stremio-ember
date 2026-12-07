# Applies a Stremio Ember icon:
#  - to the running Stremio window (title bar, taskbar, alt-tab) via WM_SETICON
#  - to the "Stremio Ember" desktop shortcut
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File set-icon.ps1 -Icon <path.ico> [-WaitSeconds 20] [-NoShortcut]
param([Parameter(Mandatory)][string]$Icon, [int]$WaitSeconds = 0, [switch]$NoShortcut)

if (-not (Test-Path $Icon)) { Write-Output "missing icon: $Icon"; exit 1 }

Add-Type -Namespace Ember -Name Win -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadImage(IntPtr h, string name, uint type, int cx, int cy, uint flags);
[DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
[DllImport("user32.dll", EntryPoint = "SetClassLongPtrW")] public static extern IntPtr SetClassLongPtr(IntPtr hWnd, int index, IntPtr value);
[DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
'@

# shortcut first (works even if Stremio isn't open)
if (-not $NoShortcut) {
  $ws = New-Object -ComObject WScript.Shell
  foreach ($lnk in @(
    (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Stremio Ember.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'Stremio Ember.lnk')
  )) {
    if (-not (Test-Path $lnk)) { continue }
    $s = $ws.CreateShortcut($lnk); $s.IconLocation = "$Icon,0"; $s.Save()
    (Get-Item $lnk).LastWriteTime = Get-Date
    Write-Output "shortcut updated: $lnk"
  }
}

# running window(s)
$deadline = (Get-Date).AddSeconds($WaitSeconds)
do {
  $wins = Get-Process stremio-shell-ng -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }
  if ($wins) { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)

if (-not $wins) { Write-Output "no Stremio window"; exit 0 }
# right after launch the first window can be the splash screen; let the real one settle, then re-find it
if ($WaitSeconds -gt 0) {
  Start-Sleep -Seconds 4
  $wins = Get-Process stremio-shell-ng -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }
  if (-not $wins) { Write-Output "no Stremio window"; exit 0 }
}
$LR_LOADFROMFILE = 0x10
$big = [Ember.Win]::LoadImage([IntPtr]::Zero, $Icon, 1, [Ember.Win]::GetSystemMetrics(11), [Ember.Win]::GetSystemMetrics(12), $LR_LOADFROMFILE)
$small = [Ember.Win]::LoadImage([IntPtr]::Zero, $Icon, 1, [Ember.Win]::GetSystemMetrics(49), [Ember.Win]::GetSystemMetrics(50), $LR_LOADFROMFILE)
foreach ($p in $wins) {
  $h = $p.MainWindowHandle
  [void][Ember.Win]::SendMessage($h, 0x80, [IntPtr]1, $big)    # WM_SETICON, ICON_BIG
  [void][Ember.Win]::SendMessage($h, 0x80, [IntPtr]0, $small)  # WM_SETICON, ICON_SMALL
  [void][Ember.Win]::SetClassLongPtr($h, -14, $big)            # GCLP_HICON
  [void][Ember.Win]::SetClassLongPtr($h, -34, $small)          # GCLP_HICONSM
}
Write-Output "window icon set"

# Taskbar: Stremio identifies itself with an app ID, so the taskbar shows the icon of that app's
# Start menu entry. Give the Ember window its own ID + relaunch icon so it gets its own button/icon.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace EmberTaskbar {
  [StructLayout(LayoutKind.Sequential, Pack = 4)] public struct PropKey { public Guid fmtid; public uint pid; public PropKey(Guid g, uint p) { fmtid = g; pid = p; } }
  [StructLayout(LayoutKind.Explicit, Size = 24)] public struct PropVariant { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    [PreserveSig] int GetCount(out uint c);
    [PreserveSig] int GetAt(uint i, out PropKey k);
    [PreserveSig] int GetValue(ref PropKey k, out PropVariant v);
    [PreserveSig] int SetValue(ref PropKey k, ref PropVariant v);
    [PreserveSig] int Commit();
  }
  public static class Win {
    [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore ps);
    static readonly Guid AUMID = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    static void Set(IPropertyStore ps, uint pid, string value) {
      var k = new PropKey(AUMID, pid);
      var v = new PropVariant { vt = 31, p = Marshal.StringToCoTaskMemUni(value) }; // VT_LPWSTR
      ps.SetValue(ref k, ref v);
    }
    public static int Apply(IntPtr hwnd, string id, string icon, string name, string command) {
      var iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
      IPropertyStore ps;
      int hr = SHGetPropertyStoreForWindow(hwnd, ref iid, out ps);
      if (hr != 0) return hr;
      Set(ps, 2, command);   // RelaunchCommand
      Set(ps, 3, icon);      // RelaunchIconResource
      Set(ps, 4, name);      // RelaunchDisplayNameResource
      Set(ps, 5, id);        // ID (set last)
      return ps.Commit();
    }
  }
}
'@
$cmd = "`"$env:WINDIR\System32\wscript.exe`" `"$PSScriptRoot\launch.vbs`""
foreach ($p in $wins) {
  $hr = [EmberTaskbar.Win]::Apply($p.MainWindowHandle, "StremioEmber.App", "$Icon,0", "Stremio Ember", $cmd)
  Write-Output "taskbar identity: $(if ($hr -eq 0) { 'ok' } else { 'failed ' + $hr })"
}
