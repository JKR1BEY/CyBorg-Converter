'use strict';

const { normalizePath, normalizePaths } = require('./paths');

/* PowerShell يطبع كل مسار محدَّد بصيغة FC_PATH:<base64 UTF-8> عشان المسافات
   والحروف العربية ومسارات UNC/الطويلة توصل من غير أي تشويه بالترميز.
   بيدعم نوافذ المستكشف وأيقونات سطح المكتب (بما فيه Desktop المُعاد توجيهه لـ OneDrive). */
const EXPLORER_SELECTION_SCRIPT = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
[ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFcServiceProvider {
  [PreserveSig] int QueryService(ref Guid sid, ref Guid iid, out IntPtr obj);
}
[ComImport, Guid("00000114-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFcOleWindow {
  [PreserveSig] int GetWindow(out IntPtr hwnd);
}
public class FcWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string n);
  // التبويب الظاهر = أول ShellTabWindowClass بترتيب النوافذ (0 = نسخة ويندوز بدون تبويبات)
  public static long ActiveTab(long hwnd) {
    return FindWindowEx(new IntPtr(hwnd), IntPtr.Zero, "ShellTabWindowClass", null).ToInt64();
  }
  // نافذة التبويب اللي بيتبعله عنصر Shell.Application.Windows (0 = ما قدرنا نعرف)
  public static long TabOf(object window) {
    IntPtr p = IntPtr.Zero;
    try {
      IFcServiceProvider sp = window as IFcServiceProvider;
      if (sp == null) return 0;
      Guid sid = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837"); // SID_STopLevelBrowser
      Guid iid = new Guid("000214E2-0000-0000-C000-000000000046"); // IShellBrowser
      if (sp.QueryService(ref sid, ref iid, out p) != 0 || p == IntPtr.Zero) return 0;
      IntPtr h;
      return ((IFcOleWindow)Marshal.GetObjectForIUnknown(p)).GetWindow(out h) == 0 ? h.ToInt64() : 0;
    } catch {
      return 0;
    } finally {
      if (p != IntPtr.Zero) Marshal.Release(p);
    }
  }
}
"@
function Emit-FcPath([string]$p) {
  if (-not $p) { return }
  $b = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))
  Write-Output "FC_PATH:$b"
}
function Emit-FcErr([string]$prefix, [string]$m) {
  $b = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$m))
  Write-Output ($prefix + ':' + $b)
}
function Emit-Selection($Window) {
  $doc = $Window.Document
  if ($null -eq $doc) { return }
  foreach ($i in $doc.SelectedItems()) {
    # أيقونات مثل "هذا الكمبيوتر" إلها مسار وهمي مش ملف
    if ($i.IsFileSystem) { Emit-FcPath ([string]$i.Path) }
  }
}
try {
  $fg = [FcWin]::GetForegroundWindow()
  $root = [FcWin]::GetAncestor($fg, 2)
  $targets = New-Object System.Collections.Generic.List[Int64]
  if ($fg -ne [IntPtr]::Zero) { $targets.Add($fg.ToInt64()) }
  if ($root -ne [IntPtr]::Zero -and $root -ne $fg) { $targets.Add($root.ToInt64()) }
  $sh = New-Object -ComObject Shell.Application
  foreach ($w in $sh.Windows()) {
    try {
      if ($targets.Contains([int64]$w.HWND)) {
        # كل تبويبات المستكشف إلها نفس HWND — مناخد التبويب الظاهر بس
        $active = [FcWin]::ActiveTab([int64]$w.HWND)
        $tab = [FcWin]::TabOf($w)
        if ($active -ne 0 -and $tab -ne 0 -and $tab -ne $active) { continue }
        Emit-Selection $w
      }
    } catch {
      Emit-FcErr 'FC_WERR' $_.Exception.Message
    }
  }
  $rootCls = ''
  if ($root -ne [IntPtr]::Zero) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][FcWin]::GetClassName($root, $sb, 256)
    $rootCls = $sb.ToString()
  }
  if ($rootCls -eq 'Progman' -or $rootCls -eq 'WorkerW') {
    try {
      $deskHwnd = 0
      # SWC_DESKTOP = 8, SWFO_NEEDDISPATCH = 1
      $desk = $sh.Windows().FindWindowSW(0, '', 8, [ref]$deskHwnd, 1)
      if ($desk) { Emit-Selection $desk }
    } catch {
      Emit-FcErr 'FC_WERR' $_.Exception.Message
    }
  }
  Write-Output 'FC_OK'
} catch {
  Emit-FcErr 'FC_ERR' $_.Exception.Message
}
`;

function decodeBase64Utf8(value) {
  try {
    return Buffer.from(String(value || '').trim(), 'base64').toString('utf8');
  } catch (_) {
    return '';
  }
}

function parseSelectionOutput(stdout) {
  const paths = [];
  const errors = [];
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('FC_PATH:')) {
      const p = normalizePath(decodeBase64Utf8(line.slice(8)));
      if (p) paths.push(p);
    } else if (line.startsWith('FC_ERR:')) {
      errors.push(decodeBase64Utf8(line.slice(7)));
    } else if (line.startsWith('FC_WERR:')) {
      errors.push(decodeBase64Utf8(line.slice(8)));
    }
  }
  return { paths: normalizePaths(paths), errors: errors.filter(Boolean) };
}

module.exports = { EXPLORER_SELECTION_SCRIPT, parseSelectionOutput };
