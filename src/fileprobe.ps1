# فحص "هل المؤشر فوق ملف؟" لاختصار السحب من سطح المكتب والمستكشف.
#
# بيقرأ أوامر من الـ stdin كل سطر:  x,y  (إحداثيات فيزيائية)
# وبيرجّع سطرين:  M<قناع> مفاتيح التعديل المضغوطة فعلياً (1=Ctrl 2=Alt 4=Shift 8=Win)
# وبعده:  1 (فوق ملف) أو 0 (مش فوق ملف).
# أول ما يجهز بيطبع READY.
#
# سطح المكتب الكلاسيكي (Progman/WorkerW ← SHELLDLL_DefView ← SysListView32)
# ما بيعرض عناصره عبر UI Automation على أغلب الأجهزة، فمنفحصه مباشرة بـ
# Win32 LVM_HITTEST / LVM_GETITEMRECT عبر ذاكرة مؤقتة ببروسس explorer.
# وإذا كانت المسكة جوّا نافذة مستكشف عادية منرجع لـ UI Automation.

$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class FcProbe {
  public delegate bool EnumProc(IntPtr h, IntPtr l);

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string n);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] public static extern IntPtr VirtualAllocEx(IntPtr hp, IntPtr addr, UIntPtr size, uint allocType, uint protect);
  [DllImport("kernel32.dll")] public static extern bool VirtualFreeEx(IntPtr hp, IntPtr addr, UIntPtr size, uint freeType);
  [DllImport("kernel32.dll")] public static extern bool WriteProcessMemory(IntPtr hp, IntPtr addr, byte[] buf, UIntPtr size, out UIntPtr written);
  [DllImport("kernel32.dll")] public static extern bool ReadProcessMemory(IntPtr hp, IntPtr addr, byte[] buf, UIntPtr size, out UIntPtr read);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);

  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);

  static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  public static int Modifiers() {
    int m = 0;
    if (Down(0x11)) m |= 1;
    if (Down(0x12)) m |= 2;
    if (Down(0x10)) m |= 4;
    if (Down(0x5B) || Down(0x5C)) m |= 8;
    return m;
  }

  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }

  const int LVM_GETITEMCOUNT = 0x1004;
  const int LVM_GETITEMRECT = 0x100E;
  const int LVM_HITTEST = 0x1012;

  public static void EnableDpi() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
  }

  static string Cls(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    StringBuilder s = new StringBuilder(256);
    GetClassName(h, s, 256);
    return s.ToString();
  }

  static IntPtr FindChild(IntPtr parent, string cls) {
    IntPtr direct = FindWindowEx(parent, IntPtr.Zero, cls, null);
    if (direct != IntPtr.Zero) return direct;
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(parent, delegate(IntPtr c, IntPtr l) {
      if (Cls(c) == cls) { found = c; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  static IntPtr FindDesktopListView(int x, int y) {
    IntPtr best = IntPtr.Zero;
    int bestScore = -1;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      string cls = Cls(h);
      if (cls != "Progman" && cls != "WorkerW") return true;
      IntPtr def = FindChild(h, "SHELLDLL_DefView");
      if (def == IntPtr.Zero) return true;
      IntPtr lv = FindChild(def, "SysListView32");
      if (lv == IntPtr.Zero) return true;
      RECT r;
      if (!GetWindowRect(lv, out r)) return true;
      if (x < r.L - 2 || x > r.R + 2 || y < r.T - 2 || y > r.B + 2) return true;
      int score = 0;
      if (IsWindowVisible(lv)) score += 4;
      if (IsWindowVisible(def)) score += 2;
      if (IsWindowVisible(h)) score += 1;
      if (score > bestScore) { bestScore = score; best = lv; }
      return true;
    }, IntPtr.Zero);
    return best;
  }

  // -1 = مش فوق سطح المكتب (خلّي UI Automation تفحص نوافذ المستكشف)
  //  0 = فوق سطح المكتب بس مش فوق أيقونة ملف
  //  1 = فوق أيقونة/اسم ملف على سطح المكتب
  public static int AtPoint(int x, int y) {
    POINT pt;
    pt.X = x;
    pt.Y = y;
    IntPtr under = WindowFromPoint(pt);
    IntPtr root = GetAncestor(under, 2); // GA_ROOT
    string rootCls = Cls(root);
    if (rootCls != "Progman" && rootCls != "WorkerW") return -1;

    IntPtr lv = FindDesktopListView(x, y);
    if (lv == IntPtr.Zero) return -1;

    int count = (int)SendMessage(lv, LVM_GETITEMCOUNT, IntPtr.Zero, IntPtr.Zero);
    if (count <= 0) return 0;

    POINT cp = pt;
    if (!ScreenToClient(lv, ref cp)) return -1;

    uint pid;
    GetWindowThreadProcessId(lv, out pid);
    if (pid == 0) return -1;

    IntPtr hp = OpenProcess(0x001F0FFF, false, pid);
    if (hp == IntPtr.Zero) return -1;
    IntPtr mem = IntPtr.Zero;
    try {
      mem = VirtualAllocEx(hp, IntPtr.Zero, new UIntPtr(4096), 0x3000, 0x04);
      if (mem == IntPtr.Zero) return -1;

      // LVM_HITTEST — LVHITTESTINFO { POINT pt; UINT flags; int iItem; int iSubItem; ... }
      byte[] buf = new byte[64];
      BitConverter.GetBytes(cp.X).CopyTo(buf, 0);
      BitConverter.GetBytes(cp.Y).CopyTo(buf, 4);
      BitConverter.GetBytes(-1).CopyTo(buf, 16);
      UIntPtr n;
      if (WriteProcessMemory(hp, mem, buf, new UIntPtr((uint)buf.Length), out n)) {
        SendMessage(lv, LVM_HITTEST, new IntPtr(-1), mem);
        byte[] outBuf = new byte[32];
        if (ReadProcessMemory(hp, mem, outBuf, new UIntPtr((uint)outBuf.Length), out n)) {
          int flags = BitConverter.ToInt32(outBuf, 8);
          int item = BitConverter.ToInt32(outBuf, 12);
          if (item >= 0 && item < count && (flags & 0x000E) != 0) return 1;
        }
      }

      // احتياط: فحص مستطيل كل عنصر (LVM_GETITEMRECT مع LVIR_BOUNDS)
      for (int i = 0; i < count; i++) {
        byte[] rb = new byte[16];
        BitConverter.GetBytes(0).CopyTo(rb, 0);
        if (!WriteProcessMemory(hp, mem, rb, new UIntPtr((uint)rb.Length), out n)) break;
        IntPtr ok = SendMessage(lv, LVM_GETITEMRECT, new IntPtr(i), mem);
        if (ok == IntPtr.Zero) continue;
        byte[] ro = new byte[16];
        if (!ReadProcessMemory(hp, mem, ro, new UIntPtr((uint)ro.Length), out n)) break;
        int l = BitConverter.ToInt32(ro, 0);
        int t = BitConverter.ToInt32(ro, 4);
        int rr = BitConverter.ToInt32(ro, 8);
        int b = BitConverter.ToInt32(ro, 12);
        if (rr > l && b > t && cp.X >= l && cp.X <= rr && cp.Y >= t && cp.Y <= b) return 1;
      }
      return 0;
    } catch {
      return -1;
    } finally {
      if (mem != IntPtr.Zero) VirtualFreeEx(hp, mem, UIntPtr.Zero, 0x8000);
      CloseHandle(hp);
    }
  }
}
"@

try { [FcProbe]::EnableDpi() } catch { }

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Get-ExplorerIds {
  try {
    return @(Get-Process explorer -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  } catch {
    return @()
  }
}

function Test-UiaFileAt([double]$x, [double]$y) {
  try {
    $el = [System.Windows.Automation.AutomationElement]::FromPoint([System.Windows.Point]::new($x, $y))
  } catch {
    return 0
  }
  if (-not $el) { return 0 }

  $ids = Get-ExplorerIds
  if ($ids.Count -eq 0) { return 0 }

  $cur = $el
  for ($i = 0; $i -lt 12 -and $cur; $i++) {
    try {
      $ct = $cur.Current.ControlType
      $procId = $cur.Current.ProcessId
      if (($ct -eq [System.Windows.Automation.ControlType]::ListItem -or
           $ct -eq [System.Windows.Automation.ControlType]::DataItem) -and
          ($ids -contains $procId)) {
        return 1
      }
    } catch { }
    try {
      $cur = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($cur)
    } catch {
      break
    }
  }
  return 0
}

function Test-FileAt([double]$x, [double]$y) {
  try {
    $desk = [FcProbe]::AtPoint([int][Math]::Round($x), [int][Math]::Round($y))
    if ($desk -ge 0) { return $desk }
  } catch { }
  return (Test-UiaFileAt $x $y)
}

# سخّن الاتنين مرة واحدة قبل READY عشان أول مسكة ما تتأخر
try { $null = [FcProbe]::AtPoint(1, 1) } catch { }
try { $null = Test-UiaFileAt 1 1 } catch { }

[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()

$inv = [System.Globalization.CultureInfo]::InvariantCulture

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if (-not $line) { continue }

  $parts = $line.Split(',')
  if ($parts.Count -ne 2) {
    [Console]::Out.WriteLine('0')
    [Console]::Out.Flush()
    continue
  }

  try {
    [Console]::Out.WriteLine('M' + [FcProbe]::Modifiers())
    [Console]::Out.Flush()
  } catch { }

  $r = 0
  try {
    $x = [double]::Parse($parts[0], $inv)
    $y = [double]::Parse($parts[1], $inv)
    $r = Test-FileAt $x $y
  } catch {
    $r = 0
  }

  [Console]::Out.WriteLine($r)
  [Console]::Out.Flush()
}
