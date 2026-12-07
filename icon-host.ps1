# Long-running icon helper for the Stremio Ember proxy (server.js starts it once).
# Compiling the Windows API bits takes ~2s, so it's done once here; after that each icon
# change is instant. Reads lines from stdin:   <1|0><TAB><path to .ico>
#   1 = also update the "Stremio Ember" shortcuts, 0 = window/taskbar only
# For each line it updates the open Stremio window (title bar, taskbar) like set-icon.ps1.

$ErrorActionPreference = 'Continue'

Add-Type -Namespace Ember -Name Win -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadImage(IntPtr h, string name, uint type, int cx, int cy, uint flags);
[DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
[DllImport("user32.dll", EntryPoint = "SetClassLongPtrW")] public static extern IntPtr SetClassLongPtr(IntPtr hWnd, int index, IntPtr value);
[DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
'@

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

$ws = New-Object -ComObject WScript.Shell
$relaunch = "`"$env:WINDIR\System32\wscript.exe`" `"$PSScriptRoot\launch.vbs`""
$links = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Stremio Ember.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Stremio Ember.lnk')
)

function Apply-EmberIcon([string]$Icon, [bool]$Shortcut) {
  if (-not (Test-Path $Icon)) { return "missing icon" }
  if ($Shortcut) {
    foreach ($lnk in $links) {
      if (-not (Test-Path $lnk)) { continue }
      $s = $ws.CreateShortcut($lnk); $s.IconLocation = "$Icon,0"; $s.Save()
      (Get-Item $lnk).LastWriteTime = Get-Date
    }
  }
  $wins = Get-Process stremio-shell-ng -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }
  if (-not $wins) { return "no window" }
  $big = [Ember.Win]::LoadImage([IntPtr]::Zero, $Icon, 1, [Ember.Win]::GetSystemMetrics(11), [Ember.Win]::GetSystemMetrics(12), 0x10)
  $small = [Ember.Win]::LoadImage([IntPtr]::Zero, $Icon, 1, [Ember.Win]::GetSystemMetrics(49), [Ember.Win]::GetSystemMetrics(50), 0x10)
  foreach ($p in $wins) {
    $h = $p.MainWindowHandle
    [void][Ember.Win]::SendMessage($h, 0x80, [IntPtr]1, $big)    # WM_SETICON, ICON_BIG
    [void][Ember.Win]::SendMessage($h, 0x80, [IntPtr]0, $small)  # WM_SETICON, ICON_SMALL
    [void][Ember.Win]::SetClassLongPtr($h, -14, $big)            # GCLP_HICON
    [void][Ember.Win]::SetClassLongPtr($h, -34, $small)          # GCLP_HICONSM
    [void][EmberTaskbar.Win]::Apply($h, "StremioEmber.App", "$Icon,0", "Stremio Ember", $relaunch)
  }
  return "ok"
}

[Console]::Out.WriteLine("ready")
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $parts = $line.Split("`t", 2)
  if ($parts.Count -ne 2) { continue }
  try { $res = Apply-EmberIcon $parts[1] ($parts[0] -eq '1') } catch { $res = "error: $($_.Exception.Message)" }
  [Console]::Out.WriteLine($res)
}
