param(
  [int]$WaitPid = 0,
  [string]$AssetPath = '',
  [string]$Mode = 'installed',
  [string]$TargetExe = '',
  [string]$RunningExe = '',
  [string]$ProductName = '',
  [string]$Version = '',
  [string]$ResultFile = '',
  [string]$LogFile = '',
  [string]$IntegrityAlgorithm = 'sha256',
  [string]$IntegrityValue = '',
  [long]$ExpectedSize = 0,
  [switch]$NoRestart,
  [switch]$NoUi,
  [switch]$ElevatedChild,
  [switch]$SpawnDetached,
  [string]$SpawnInfoFile = ''
)

$ErrorActionPreference = 'Stop'
$script:ScriptPath = $PSCommandPath
$script:BackupPath = ''
$script:LastElevationError = ''
$script:Warnings = New-Object System.Collections.Generic.List[string]
$script:StaleCopiesUpdated = New-Object System.Collections.Generic.List[string]
$script:ShortcutsUpdated = New-Object System.Collections.Generic.List[string]

function Write-Log([string]$msg) {
  try {
    $dir = Split-Path -Parent $LogFile
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    Add-Content -LiteralPath $LogFile -Encoding UTF8 -Value ("{0} {1}" -f (Get-Date -Format 'o'), $msg)
  } catch { }
}

function Write-JsonFile([string]$file, $obj) {
  try {
    $dir = Split-Path -Parent $file
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $json = $obj | ConvertTo-Json -Compress
    $tmp = "$file.tmp"
    [IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
    [IO.File]::Move($tmp, $file)
  } catch { }
}

function Write-Result([string]$status, [string]$message, [string]$detail = '') {
  $obj = @{
    status = $status
    message = $message
    detail = $detail
    version = $Version
    time = (Get-Date).ToString('o')
    logFile = $LogFile
    targetExe = $TargetExe
    runningExe = $RunningExe
    mode = $Mode
    staleCopiesUpdated = @($script:StaleCopiesUpdated)
    shortcutsUpdated = @($script:ShortcutsUpdated)
    warnings = @($script:Warnings)
  }
  try {
    Write-JsonFile $ResultFile $obj
  } catch {
    Write-Log ("Failed writing result: " + $_.Exception.Message)
  }
}

function Show-ErrorBox([string]$text) {
  if ($NoUi) { return }
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($text, 'File Converter Update', 'OK', 'Error') | Out-Null
  } catch { }
}

function Get-NativeErrorCode($errRecord) {
  try {
    if ($errRecord.Exception.NativeErrorCode) { return [int]$errRecord.Exception.NativeErrorCode }
  } catch { }
  try {
    $inner = $errRecord.Exception.InnerException
    if ($inner -and $inner.NativeErrorCode) { return [int]$inner.NativeErrorCode }
  } catch { }
  try {
    $h = [int]$errRecord.Exception.HResult
    if ($h -eq -2147024891) { return 5 }
    if ($h -eq -2147024894) { return 2 }
  } catch { }
  return 0
}

function Get-FileHashHex([string]$file, [string]$algorithm) {
  $alg = if ($algorithm -ieq 'sha512') { 'SHA512' } else { 'SHA256' }
  return (Get-FileHash -LiteralPath $file -Algorithm $alg -ErrorAction Stop).Hash.ToLowerInvariant()
}

function Get-NormalizedFullPath([string]$p) {
  if (-not $p) { return '' }
  try { return [IO.Path]::GetFullPath($p.Trim().Trim('"')) } catch { return $p.Trim().Trim('"') }
}

function Quote-WinArg([string]$value) {
  if ($null -eq $value) { $value = '' }
  if ($value.Length -eq 0) { return '""' }
  $needsQuote = $false
  foreach ($ch in $value.ToCharArray()) {
    if ($ch -eq [char]32 -or $ch -eq [char]9 -or $ch -eq [char]34) { $needsQuote = $true; break }
  }
  if (-not $needsQuote) { return $value }
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append([char]34)
  $backslashes = 0
  foreach ($ch in $value.ToCharArray()) {
    if ($ch -eq [char]92) {
      $backslashes++
    } elseif ($ch -eq [char]34) {
      if ($backslashes -gt 0) { [void]$sb.Append([char]92, ($backslashes * 2)) }
      [void]$sb.Append([char]92)
      [void]$sb.Append([char]34)
      $backslashes = 0
    } else {
      if ($backslashes -gt 0) { [void]$sb.Append([char]92, $backslashes) }
      $backslashes = 0
      [void]$sb.Append($ch)
    }
  }
  if ($backslashes -gt 0) { [void]$sb.Append([char]92, ($backslashes * 2)) }
  [void]$sb.Append([char]34)
  return $sb.ToString()
}

<#
   Stage 1: launched by the app while it is still alive.
   Starts the real update helper through WMI (Win32_Process.Create) so the
   helper runs outside Electron's Windows Job Object and survives app exit.
#>

function Invoke-DetachedSpawn {
  $infoFile = $SpawnInfoFile
  if (-not $infoFile) { $infoFile = "$ResultFile.spawn.json" }
  try {
    $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $argParts = New-Object System.Collections.Generic.List[string]
    foreach ($x in @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $script:ScriptPath)) {
      $argParts.Add((Quote-WinArg $x))
    }
    $pairs = @(
      @('-WaitPid', [string]$WaitPid),
      @('-AssetPath', $AssetPath),
      @('-Mode', $Mode),
      @('-TargetExe', $TargetExe),
      @('-RunningExe', $RunningExe),
      @('-ProductName', $ProductName),
      @('-Version', $Version),
      @('-ResultFile', $ResultFile),
      @('-LogFile', $LogFile),
      @('-IntegrityAlgorithm', $IntegrityAlgorithm),
      @('-IntegrityValue', $IntegrityValue),
      @('-ExpectedSize', [string]$ExpectedSize)
    )
    foreach ($pair in $pairs) {
      $argParts.Add((Quote-WinArg $pair[0]))
      $argParts.Add((Quote-WinArg $pair[1]))
    }
    if ($NoRestart) { $argParts.Add('-NoRestart') }
    if ($NoUi) { $argParts.Add('-NoUi') }
    $cmdLine = (Quote-WinArg $exe) + ' ' + ($argParts -join ' ')
    $cwd = Split-Path -Parent $script:ScriptPath
    if (-not $cwd) { $cwd = $env:TEMP }
    $createdPid = 0
    $lastError = ''
    try {
      $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmdLine; CurrentDirectory = $cwd } -ErrorAction Stop
      if ($r -and $r.ReturnValue -eq 0 -and $r.ProcessId) {
        $createdPid = [int]$r.ProcessId
      } else {
        $lastError = "WMI Create returned " + [string]$r.ReturnValue
      }
    } catch {
      $lastError = $_.Exception.Message
    }
    if ($createdPid -le 0) {
      try {
        $cls = [wmiclass]'Win32_Process'
        $r2 = $cls.Create($cmdLine, $cwd)
        if ($r2 -and $r2.ReturnValue -eq 0 -and $r2.ProcessId) {
          $createdPid = [int]$r2.ProcessId
        } else {
          $lastError = $lastError + " | fallback=" + [string]$r2.ReturnValue
        }
      } catch {
        $lastError = $lastError + " | fallback=" + $_.Exception.Message
      }
    }
    if ($createdPid -le 0) {
      Write-JsonFile $infoFile @{ ok = $false; error = ("Could not start detached update helper: " + $lastError); time = (Get-Date).ToString('o') }
      exit 1
    }
    Write-JsonFile $infoFile @{ ok = $true; pid = $createdPid; time = (Get-Date).ToString('o') }
    exit 0
  } catch {
    try { Write-JsonFile $infoFile @{ ok = $false; error = $_.Exception.Message; time = (Get-Date).ToString('o') } } catch { }
    exit 1
  }
}

<#
   Process handling: wait for the app + every copy/child to exit, then force.
#>

function Get-NonGenericLeaf([string]$exe) {
  if (-not $exe) { return '' }
  try {
    $leaf = Split-Path -Leaf $exe
    if (-not $leaf) { return '' }
    $generic = @('electron.exe', 'powershell.exe', 'pwsh.exe', 'node.exe', 'cmd.exe', 'conhost.exe', 'explorer.exe', 'wscript.exe', 'cscript.exe', 'msiexec.exe', 'rundll32.exe', 'svchost.exe', 'python.exe')
    if ($generic -contains $leaf.ToLowerInvariant()) { return '' }
    return $leaf
  } catch { return '' }
}

function Get-KnownExeLeaves {
  $leaves = New-Object System.Collections.Generic.List[string]
  foreach ($exe in @($RunningExe, $TargetExe)) {
    $leaf = Get-NonGenericLeaf $exe
    if (-not $leaf) { continue }
    $known = $false
    foreach ($x in $leaves) { if ($x -ieq $leaf) { $known = $true; break } }
    if (-not $known) { $leaves.Add($leaf) }
  }
  return $leaves
}

function Get-NormalizedExePaths {
  $paths = New-Object System.Collections.Generic.List[string]
  foreach ($exe in @($RunningExe, $TargetExe)) {
    $full = Get-NormalizedFullPath $exe
    if (-not $full) { continue }
    $known = $false
    foreach ($x in $paths) { if ($x -ieq $full) { $known = $true; break } }
    if (-not $known) { $paths.Add($full) }
  }
  return $paths
}

function Get-AppProcesses {
  $leaves = @(Get-KnownExeLeaves)
  $paths = @(Get-NormalizedExePaths)
  $genericNames = @('powershell.exe', 'pwsh.exe', 'electron.exe', 'node.exe', 'cmd.exe', 'conhost.exe', 'explorer.exe', 'wscript.exe', 'cscript.exe', 'msiexec.exe', 'rundll32.exe', 'svchost.exe', 'python.exe')
  $result = New-Object System.Collections.Generic.List[object]
  foreach ($proc in @(Get-Process -ErrorAction SilentlyContinue)) {
    if (-not $proc) { continue }
    $procId = 0
    try { $procId = [int]$proc.Id } catch { continue }
    if ($procId -le 4 -or $procId -eq $PID) { continue }
    $procExe = ''
    try { $procExe = [string]$proc.ProcessName + '.exe' } catch { }
    $matched = $false
    if ($procExe -and ($genericNames -notcontains $procExe.ToLowerInvariant())) {
      foreach ($leaf in $leaves) {
        if ($procExe -ieq $leaf) { $matched = $true; break }
      }
    }
    if (-not $matched) {
      try {
        $full = Get-NormalizedFullPath ([string]$proc.Path)
        if ($full) {
          foreach ($p in $paths) {
            if ($p -and $full -ieq $p) { $matched = $true; break }
          }
        }
      } catch { }
    }
    if ($matched) { $result.Add($proc) }
  }
  return $result
}

function Test-MainProcessAlive {
  if ($WaitPid -le 0) { return $false }
  try {
    $p = Get-Process -Id $WaitPid -ErrorAction SilentlyContinue
    return [bool]$p
  } catch { return $false }
}

function Wait-AllAppProcessesExit {
  $deadline = (Get-Date).AddSeconds(12)
  while ((Get-Date) -lt $deadline) {
    $procs = @(Get-AppProcesses)
    $mainAlive = Test-MainProcessAlive
    if (-not $mainAlive -and $procs.Count -eq 0) { return $true }
    Start-Sleep -Milliseconds 200
  }

  $remaining = @(Get-AppProcesses)
  $mainAlive = Test-MainProcessAlive
  Write-Log ("App did not exit in time; forcing close (appProcesses=" + $remaining.Count + ", mainAlive=" + $mainAlive + ")")
  # Electron's main process respawns renderer/GPU children when they die, so the
  # force-close runs in rounds: kill the main process first, then every child, and
  # rescan until nothing is left (picking up any child spawned while dying).
  $deadline2 = (Get-Date).AddSeconds(12)
  $round = 0
  while ($true) {
    $round++
    $alive = @(Get-AppProcesses)
    $mainNow = Test-MainProcessAlive
    if (-not $mainNow -and $alive.Count -eq 0) {
      Write-Log ("All previous app processes exited (force rounds=" + $round + ")")
      return $true
    }
    $ordered = New-Object System.Collections.Generic.List[object]
    if ($mainNow -and $WaitPid -gt 4) {
      try {
        $mp = Get-Process -Id $WaitPid -ErrorAction SilentlyContinue
        if ($mp) { $ordered.Add($mp) }
      } catch { }
    }
    foreach ($proc in $alive) {
      try {
        if ($proc -and [int]$proc.Id -ne $WaitPid) { $ordered.Add($proc) }
      } catch { }
    }
    foreach ($proc in $ordered) {
      try {
        $procId = [int]$proc.Id
        if ($procId -le 4 -or $procId -eq $PID) { continue }
        Write-Log ("Force closing app process " + $procId)
        try { & taskkill.exe /PID $procId /T /F 2>$null | Out-Null } catch { }
        try { Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue } catch { }
      } catch { }
    }
    if ((Get-Date) -ge $deadline2) { break }
    Start-Sleep -Milliseconds 450
  }
  $left = @(Get-AppProcesses)
  if (-not (Test-MainProcessAlive) -and $left.Count -eq 0) {
    Write-Log "All previous app processes exited"
    return $true
  }
  $leftIds = @()
  foreach ($proc in $left) { try { $leftIds += [string]$proc.Id } catch { } }
  Write-Log ("Still running after force close: " + ($leftIds -join ','))
  throw "Could not stop all running app processes."
}

<#
   Restart + version metadata helpers
#>

function Start-TargetApp {
  if ($NoRestart) { return }
  if (-not $TargetExe -or -not (Test-Path -LiteralPath $TargetExe)) {
    throw "App executable not found after update: $TargetExe"
  }
  $dir = Split-Path -Parent $TargetExe
  Write-Log ("Starting app: " + $TargetExe)
  try {
    Start-Process -FilePath $TargetExe -WorkingDirectory $dir -WindowStyle Normal | Out-Null
  } catch {
    Write-Log ("Start-Process Normal failed; retrying default: " + $_.Exception.Message)
    Start-Process -FilePath $TargetExe -WorkingDirectory $dir | Out-Null
  }
}

function Get-ExeVersionInfo([string]$exe) {
  try {
    $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    return [PSCustomObject]@{ Product = [string]$vi.ProductVersion; File = [string]$vi.FileVersion }
  } catch { return $null }
}

function Get-MajorMinorBuild([string]$s) {
  if (-not $s) { return '' }
  $m = [regex]::Match($s, '(\d+)\.(\d+)\.(\d+)')
  if ($m.Success) { return ("{0}.{1}.{2}" -f $m.Groups[1].Value, $m.Groups[2].Value, $m.Groups[3].Value) }
  return ''
}

function Test-VersionMatches([string]$exe, [string]$expected) {
  $want = Get-MajorMinorBuild $expected
  if (-not $want) { return $true }
  $vi = Get-ExeVersionInfo $exe
  if (-not $vi) { return $false }
  $p = Get-MajorMinorBuild $vi.Product
  $f = Get-MajorMinorBuild $vi.File
  return ($p -eq $want -or $f -eq $want)
}

function Get-ExeVersionLabel([string]$exe) {
  $vi = Get-ExeVersionInfo $exe
  if (-not $vi) { return 'unknown' }
  return ("product=" + $vi.Product + " file=" + $vi.File)
}

<#
   Install location discovery + stale duplicate cleanup + shortcut repair
#>

function Get-RegistryInstallDirs {
  $dirs = New-Object System.Collections.Generic.List[string]
  $addDir = {
    param([string]$dir)
    if (-not $dir) { return }
    $full = Get-NormalizedFullPath $dir
    if (-not $full) { return }
    foreach ($d in $dirs) { if ($d -ieq $full) { return } }
    $dirs.Add($full)
  }
  $leaves = @(Get-KnownExeLeaves)
  $roots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
  )
  foreach ($root in $roots) {
    try {
      foreach ($key in @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)) {
        try {
          $p = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
          if (-not $p) { continue }
          $displayName = [string]$p.DisplayName
          $icon = [string]$p.DisplayIcon
          $loc = [string]$p.InstallLocation
          $appMatch = $false
          if ($displayName -match '(?i)FileConverter|CyBorg|tasweeq') { $appMatch = $true }
          if ($ProductName -and $displayName -and $displayName.IndexOf($ProductName, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { $appMatch = $true }
          if ($icon) {
            $iconPath = ($icon -replace ',\s*-?\d+\s*$', '').Trim().Trim('"')
            if ($iconPath) {
              $iconLeaf = ''
              try { $iconLeaf = Split-Path -Leaf $iconPath } catch { }
              foreach ($l in $leaves) {
                if ($iconLeaf -and $iconLeaf -ieq $l) { $appMatch = $true; break }
              }
              if ($appMatch -and (Test-Path -LiteralPath $iconPath)) {
                & $addDir (Split-Path -Parent $iconPath)
              }
            }
          }
          if ($appMatch -and $loc) {
            $locPath = $loc.Trim().Trim('"')
            if ($locPath.EndsWith('.exe', [System.StringComparison]::OrdinalIgnoreCase)) { $locPath = Split-Path -Parent $locPath }
            if ($locPath -and (Test-Path -LiteralPath $locPath)) { & $addDir $locPath }
          }
        } catch { }
      }
    } catch { }
  }
  return $dirs
}

function Get-StandardInstallDirs {
  $dirs = New-Object System.Collections.Generic.List[string]
  $addDir = {
    param([string]$dir)
    if (-not $dir) { return }
    $full = Get-NormalizedFullPath $dir
    if (-not $full) { return }
    foreach ($d in $dirs) { if ($d -ieq $full) { return } }
    $dirs.Add($full)
  }
  $leaves = @(Get-KnownExeLeaves)
  $roots = @()
  if ($env:LOCALAPPDATA) { $roots += (Join-Path $env:LOCALAPPDATA 'Programs') }
  if ($env:ProgramFiles) { $roots += $env:ProgramFiles }
  if (${env:ProgramFiles(x86)}) { $roots += ${env:ProgramFiles(x86)} }
  foreach ($root in $roots) {
    if (-not $root -or -not (Test-Path -LiteralPath $root)) { continue }
    try {
      foreach ($child in @(Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue)) {
        foreach ($leaf in $leaves) {
          $candExe = Join-Path $child.FullName $leaf
          if (Test-Path -LiteralPath $candExe) { & $addDir $child.FullName; break }
        }
      }
    } catch { }
  }
  return $dirs
}

function Get-InstalledExeCandidates {
  $candidates = New-Object System.Collections.Generic.List[string]
  $leaves = @(Get-KnownExeLeaves)
  $dirs = New-Object System.Collections.Generic.List[string]
  foreach ($d in @(Get-RegistryInstallDirs)) {
    if ($d -and -not ($dirs -contains $d)) { $dirs.Add($d) }
  }
  foreach ($d in @(Get-StandardInstallDirs)) {
    if ($d -and -not ($dirs -contains $d)) { $dirs.Add($d) }
  }
  foreach ($dir in $dirs) {
    foreach ($leaf in $leaves) {
      try {
        $exe = Join-Path $dir $leaf
        if (Test-Path -LiteralPath $exe) {
          $full = Get-NormalizedFullPath $exe
          if ($candidates -notcontains $full) { $candidates.Add($full) }
        }
      } catch { }
    }
  }
  return $candidates
}

function Find-InstalledExe {
  if ($TargetExe -and (Test-Path -LiteralPath $TargetExe)) {
    if (-not $Version -or (Test-VersionMatches $TargetExe $Version)) {
      return (Get-NormalizedFullPath $TargetExe)
    }
  }
  $candidates = @(Get-InstalledExeCandidates)
  $rows = @()
  foreach ($exe in $candidates) {
    try {
      if (-not (Test-Path -LiteralPath $exe)) { continue }
      if ($Version -and -not (Test-VersionMatches $exe $Version)) { continue }
      $item = Get-Item -LiteralPath $exe -ErrorAction Stop
      $rows += [PSCustomObject]@{ Path = $item.FullName; Time = $item.LastWriteTimeUtc }
    } catch { }
  }
  if ($rows.Count -gt 0) {
    $best = $rows | Sort-Object Time -Descending | Select-Object -First 1
    return $best.Path
  }
  if (-not $Version -and $TargetExe -and (Test-Path -LiteralPath $TargetExe)) {
    return (Get-NormalizedFullPath $TargetExe)
  }
  return ''
}

function Copy-AppTree([string]$srcDir, [string]$dstDir) {
  try {
    # /E and never /MIR: the target folder may also hold the user's own files
    & robocopy.exe $srcDir $dstDir /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP 2>&1 | Out-Null
    $code = $LASTEXITCODE
    if ($code -lt 8) { return $true }
    Write-Log ("robocopy failed (code " + $code + "): " + $srcDir + " -> " + $dstDir)
  } catch {
    Write-Log ("robocopy exception: " + $_.Exception.Message)
  }
  try {
    Copy-Item -Path (Join-Path $srcDir '*') -Destination $dstDir -Recurse -Force -ErrorAction Stop
    return $true
  } catch {
    Write-Log ("Copy-Item fallback failed: " + $_.Exception.Message)
  }
  return $false
}

function Sync-StaleCopies([string]$canonicalExe) {
  $canonicalExe = Get-NormalizedFullPath $canonicalExe
  if (-not $canonicalExe -or -not (Test-Path -LiteralPath $canonicalExe)) { return }
  $canonicalDir = Get-NormalizedFullPath (Split-Path -Parent $canonicalExe)
  $leaves = @(Get-KnownExeLeaves)
  $dirs = New-Object System.Collections.Generic.List[string]
  foreach ($d in @(Get-RegistryInstallDirs)) {
    $full = Get-NormalizedFullPath $d
    if ($full -and ($dirs -notcontains $full)) { $dirs.Add($full) }
  }
  foreach ($d in @(Get-StandardInstallDirs)) {
    $full = Get-NormalizedFullPath $d
    if ($full -and ($dirs -notcontains $full)) { $dirs.Add($full) }
  }
  $driveRoot = ''
  try { $driveRoot = [IO.Path]::GetPathRoot($canonicalDir) } catch { }
  foreach ($dir in $dirs) {
    if (-not $dir -or $dir -ieq $canonicalDir) { continue }
    if ($driveRoot -and $dir -ieq $driveRoot) { continue }
    foreach ($leaf in $leaves) {
      $staleExe = ''
      try { $staleExe = Join-Path $dir $leaf } catch { continue }
      if (-not $staleExe -or -not (Test-Path -LiteralPath $staleExe)) { continue }
      $normStale = Get-NormalizedFullPath $staleExe
      if ($normStale -ieq $canonicalExe) { continue }
      if ($Version -and (Test-VersionMatches $normStale $Version)) {
        Write-Log ("Stale copy already current: " + $normStale)
        continue
      }
      Write-Log ("Updating stale copy: " + $dir)
      if (Copy-AppTree $canonicalDir $dir) {
        if (-not $Version -or (Test-VersionMatches $normStale $Version)) {
          if (-not $script:StaleCopiesUpdated.Contains($dir)) { $script:StaleCopiesUpdated.Add($dir) }
          Write-Log ("Stale copy updated: " + $dir)
        } else {
          $w = "Stale copy still reports wrong version: " + $dir
          if (-not $script:Warnings.Contains($w)) { $script:Warnings.Add($w) }
          Write-Log $w
        }
      } else {
        $w = "Could not update stale copy: " + $dir
        if (-not $script:Warnings.Contains($w)) { $script:Warnings.Add($w) }
        Write-Log $w
      }
    }
  }
}

function Update-AppShortcuts([string]$canonicalExe) {
  $canonicalExe = Get-NormalizedFullPath $canonicalExe
  if (-not $canonicalExe) { return }
  $canonicalDir = Get-NormalizedFullPath (Split-Path -Parent $canonicalExe)
  $leaves = @(Get-KnownExeLeaves)
  $canonicalLeaf = ''
  try { $canonicalLeaf = Split-Path -Leaf $canonicalExe } catch { }
  if ($canonicalLeaf -and ($leaves -notcontains $canonicalLeaf)) { $leaves += $canonicalLeaf }

  $roots = New-Object System.Collections.Generic.List[string]
  $addRoot = {
    param([string]$root)
    if (-not $root) { return }
    $full = ''
    try { $full = [IO.Path]::GetFullPath($root) } catch { return }
    if (-not $full -or -not (Test-Path -LiteralPath $full)) { return }
    foreach ($r in $roots) { if ($r -ieq $full) { return } }
    $roots.Add($full)
  }
  & $addRoot ([Environment]::GetFolderPath('Desktop'))
  & $addRoot ([Environment]::GetFolderPath('CommonDesktopDirectory'))
  & $addRoot ([Environment]::GetFolderPath('Programs'))
  & $addRoot ([Environment]::GetFolderPath('CommonPrograms'))
  & $addRoot ([Environment]::GetFolderPath('StartMenu'))
  & $addRoot ([Environment]::GetFolderPath('CommonStartMenu'))

  $shell = $null
  try { $shell = New-Object -ComObject Shell.Application } catch { Write-Log ("Shell.Application unavailable: " + $_.Exception.Message); return }
  if (-not $shell) { return }
  $checked = New-Object System.Collections.Generic.List[string]
  $programsRoot = ''
  try { $programsRoot = [IO.Path]::GetFullPath([Environment]::GetFolderPath('Programs')) } catch { }
  $programsFound = $false
  foreach ($root in $roots) {
    $lnks = @()
    try { $lnks = @(Get-ChildItem -LiteralPath $root -Recurse -Filter '*.lnk' -File -ErrorAction SilentlyContinue) } catch { }
    foreach ($file in $lnks) {
      $fullLnk = ''
      try { $fullLnk = $file.FullName } catch { continue }
      if (-not $fullLnk -or ($checked -contains $fullLnk)) { continue }
      $checked.Add($fullLnk)
      try {
        $folder = $shell.Namespace($file.DirectoryName)
        if (-not $folder) { continue }
        $item = $folder.ParseName($file.Name)
        if (-not $item) { continue }
        $lnk = $item.GetLink
        if (-not $lnk) { continue }
        $target = [string]$lnk.Path
        if (-not $target) { continue }
        $targetLeaf = ''
        try { $targetLeaf = Split-Path -Leaf $target } catch { }
        if (-not $targetLeaf) { continue }
        $matched = $false
        foreach ($leaf in $leaves) { if ($targetLeaf -ieq $leaf) { $matched = $true; break } }
        if (-not $matched) { continue }
        if ($programsRoot -and $root -ieq $programsRoot) { $programsFound = $true }
        $normTarget = Get-NormalizedFullPath $target
        $workDir = [string]$lnk.WorkingDirectory
        $need = ($normTarget -ine $canonicalExe) -or ($workDir -ine $canonicalDir)
        if (-not $need) { continue }
        $lnk.Path = $canonicalExe
        $lnk.WorkingDirectory = $canonicalDir
        try { $lnk.SetIconLocation($canonicalExe, 0) } catch { }
        $lnk.Save()
        if (-not $script:ShortcutsUpdated.Contains($fullLnk)) { $script:ShortcutsUpdated.Add($fullLnk) }
        Write-Log ("Shortcut repaired: " + $fullLnk)
      } catch {
        Write-Log ("Shortcut check failed: " + $fullLnk + " -> " + $_.Exception.Message)
      }
    }
  }

  # تأكد من وجود اختصار في قائمة ابدأ يشير للنسخة المحدّثة (حتى لو Windows Search/Start اعتمد عليه)
  if ($Mode -ne 'portable' -and -not $programsFound -and $programsRoot -and (Test-Path -LiteralPath $programsRoot)) {
    try {
      $name = $ProductName
      if (-not $name) { $name = [IO.Path]::GetFileNameWithoutExtension($canonicalExe) }
      $newLnk = Join-Path $programsRoot ($name + '.lnk')
      $wsh = New-Object -ComObject WScript.Shell
      $sc = $wsh.CreateShortcut($newLnk)
      $sc.TargetPath = $canonicalExe
      $sc.WorkingDirectory = $canonicalDir
      $sc.IconLocation = ($canonicalExe + ',0')
      $sc.Description = $name
      $sc.Save()
      if (-not $script:ShortcutsUpdated.Contains($newLnk)) { $script:ShortcutsUpdated.Add($newLnk) }
      Write-Log ("Start Menu shortcut created: " + $newLnk)
    } catch {
      $w = "Could not create Start Menu shortcut: " + $_.Exception.Message
      if (-not $script:Warnings.Contains($w)) { $script:Warnings.Add($w) }
      Write-Log $w
    }
  }
}

<#
   Installer + portable replacement
#>

function Invoke-Setup([string]$installerPath) {
  $argList = @('--updated', '/S')
  $proc = $null
  try {
    Write-Log ("Running installer directly: " + $installerPath)
    $proc = Start-Process -FilePath $installerPath -ArgumentList $argList -Wait -PassThru -ErrorAction Stop
  } catch {
    $err = $_
    $native = Get-NativeErrorCode $err
    Write-Log ("Installer direct run failed: native=" + $native + " " + $err.Exception.Message)
    if ($native -eq 1223) { throw "Elevation was cancelled by the user." }
    $needsElevation = ($native -eq 740 -or $native -eq 5 -or $err.Exception -is [System.ComponentModel.Win32Exception] -or $err.Exception -is [System.UnauthorizedAccessException])
    if (-not $needsElevation) { throw }
    $proc = $null
    try {
      Write-Log "Retrying installer with elevation"
      $proc = Start-Process -FilePath $installerPath -ArgumentList $argList -Verb RunAs -Wait -PassThru -ErrorAction Stop
    } catch {
      $err2 = $_
      $native2 = Get-NativeErrorCode $err2
      Write-Log ("Elevated installer failed: native=" + $native2 + " " + $err2.Exception.Message)
      if ($native2 -eq 1223) { throw "Elevation was cancelled by the user." }
      throw
    }
  }
  if ($null -ne $proc -and $proc.ExitCode -ne 0) {
    throw "Installer exited with code $($proc.ExitCode)"
  }
}

function Quote-Arg([string]$value) {
  if ($null -eq $value) { $value = '' }
  return '"' + ($value -replace '"', '\"') + '"'
}

function Invoke-ElevatedChild {
  $argList = @(
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', $script:ScriptPath,
    '-WaitPid', [string]$WaitPid,
    '-AssetPath', $AssetPath,
    '-Mode', 'portable',
    '-TargetExe', $TargetExe,
    '-RunningExe', $RunningExe,
    '-ProductName', $ProductName,
    '-Version', $Version,
    '-ResultFile', $ResultFile,
    '-LogFile', $LogFile,
    '-IntegrityAlgorithm', $IntegrityAlgorithm,
    '-IntegrityValue', $IntegrityValue,
    '-ExpectedSize', [string]$ExpectedSize,
    '-ElevatedChild'
  )
  if ($NoRestart) { $argList += '-NoRestart' }
  $argList += '-NoUi'
  $argString = ($argList | ForEach-Object { Quote-Arg ([string]$_) }) -join ' '
  try {
    Write-Log "Requesting elevation for portable replacement"
    $p = Start-Process -FilePath 'powershell.exe' -ArgumentList $argString -Verb RunAs -Wait -PassThru -ErrorAction Stop
    if ($p.ExitCode -eq 0) { return $true }
    $script:LastElevationError = "Elevated helper exited with code $($p.ExitCode)"
    return $false
  } catch {
    $err = $_
    $native = Get-NativeErrorCode $err
    if ($native -eq 1223) { $script:LastElevationError = 'Elevation was cancelled by the user.' }
    else { $script:LastElevationError = $err.Exception.Message }
    Write-Log ("Elevation request failed: " + $script:LastElevationError)
    return $false
  }
}

function Restore-Backup {
  if ($script:BackupPath -and (Test-Path -LiteralPath $script:BackupPath) -and $TargetExe) {
    for ($i = 0; $i -lt 20; $i++) {
      try {
        Copy-Item -LiteralPath $script:BackupPath -Destination $TargetExe -Force -ErrorAction Stop
        Write-Log "Previous version restored from backup"
        return $true
      } catch {
        Start-Sleep -Milliseconds 300
      }
    }
    Write-Log "Could not restore backup automatically"
  }
  return $false
}

function Apply-Portable {
  if (-not $TargetExe -or -not (Test-Path -LiteralPath $TargetExe)) {
    throw "Portable executable not found: $TargetExe"
  }
  $backup = "$TargetExe.old"
  $script:BackupPath = $backup
  try {
    if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }
    Copy-Item -LiteralPath $TargetExe -Destination $backup -Force -ErrorAction Stop
    Write-Log ("Backup created: " + $backup)
  } catch {
    $script:BackupPath = ''
    $err = $_
    $native = Get-NativeErrorCode $err
    if (($native -eq 5 -or $err.Exception -is [System.UnauthorizedAccessException]) -and -not $ElevatedChild) {
      if (Invoke-ElevatedChild) { return $true }
      throw ("Access denied while updating; " + $script:LastElevationError)
    }
    throw ("Could not create backup: " + $err.Exception.Message)
  }

  $replaced = $false
  $needElevation = $false
  for ($i = 0; $i -lt 30; $i++) {
    try {
      Copy-Item -LiteralPath $AssetPath -Destination $TargetExe -Force -ErrorAction Stop
      $replaced = $true
      break
    } catch {
      $err = $_
      $native = Get-NativeErrorCode $err
      if ($native -eq 5 -or $err.Exception -is [System.UnauthorizedAccessException] -or $err.Exception.Message -match '(?i)access.*denied|denied') {
        $needElevation = $true
        break
      }
      Start-Sleep -Milliseconds 500
    }
  }

  if (-not $replaced -and $needElevation -and -not $ElevatedChild) {
    if (Invoke-ElevatedChild) { return $true }
    throw ("Access denied while replacing the app; " + $script:LastElevationError)
  }
  if (-not $replaced) { throw "Could not replace the app file (it may still be locked)." }

  if ($IntegrityValue) {
    $actual = Get-FileHashHex $TargetExe $IntegrityAlgorithm
    if ($actual -ne $IntegrityValue.ToLowerInvariant()) {
      throw "Replaced file failed integrity verification."
    }
  }
  Write-Log "Portable replacement copied and verified"
  return $false
}

function Remove-BackupIfPresent {
  if ($script:BackupPath -and (Test-Path -LiteralPath $script:BackupPath)) {
    try { Remove-Item -LiteralPath $script:BackupPath -Force -ErrorAction SilentlyContinue } catch { }
  }
}

function Assert-UpdateFile {
  if (-not $AssetPath -or -not (Test-Path -LiteralPath $AssetPath)) { throw "Update file not found." }
  $info = Get-Item -LiteralPath $AssetPath -ErrorAction Stop
  if ($ExpectedSize -gt 0 -and $info.Length -ne $ExpectedSize) {
    throw "Update file size mismatch ($($info.Length) != $ExpectedSize)."
  }
  if ($IntegrityValue) {
    $actual = Get-FileHashHex $AssetPath $IntegrityAlgorithm
    if ($actual -ne $IntegrityValue.ToLowerInvariant()) { throw "Update file failed integrity verification." }
  }
  Write-Log "Asset verified"
}

function Invoke-RealUpdate {
  Write-Log ("Helper started: mode=" + $Mode + " version=" + $Version + " pid=" + $WaitPid + " target=" + $TargetExe + " running=" + $RunningExe + " asset=" + $AssetPath)
  Assert-UpdateFile

  if (-not (Wait-AllAppProcessesExit)) {
    throw "Could not wait for previous app processes to exit."
  }
  Write-Log "Previous app processes exited"

  if ($Mode -eq 'portable') {
    $childHandled = Apply-Portable
    if ($childHandled) {
      Write-Log "Elevated helper completed the replacement"
      exit 0
    }
    $TargetExe = Get-NormalizedFullPath $TargetExe
    Start-TargetApp
    Remove-BackupIfPresent
    Write-Result 'success' ("Updated to " + $Version) ''
  } else {
    Invoke-Setup $AssetPath
    Write-Log "Installer completed"
    $found = ''
    for ($i = 0; $i -lt 60 -and -not $found; $i++) {
      Start-Sleep -Milliseconds 500
      $found = Find-InstalledExe
    }
    if (-not $found) { throw "Installed app executable was not found with version $Version after setup." }
    $TargetExe = Get-NormalizedFullPath $found
    if ($Version -and -not (Test-VersionMatches $TargetExe $Version)) {
      throw ("Installed executable version mismatch: " + $TargetExe + " (" + (Get-ExeVersionLabel $TargetExe) + ")")
    }
    Write-Log ("Installed executable verified: " + $TargetExe + " (" + (Get-ExeVersionLabel $TargetExe) + ")")
    Sync-StaleCopies $TargetExe
    Update-AppShortcuts $TargetExe
    Start-TargetApp
    Write-Result 'success' ("Updated to " + $Version) ''
  }
  Write-Log ("Update succeeded: " + $TargetExe)
  exit 0
}

if ($SpawnDetached) {
  Invoke-DetachedSpawn
}

try {
  Invoke-RealUpdate
} catch {
  $msg = $_.Exception.Message
  Write-Log ("ERROR: " + $msg)
  Write-Log ($_.Exception.ToString())
  if ($Mode -eq 'portable') { Restore-Backup | Out-Null }
  Write-Result 'error' $msg ($_.Exception.ToString())
  # The restarted app reads the result file and tells the user; the box is only for when it cannot start
  try {
    Start-TargetApp
  } catch {
    Write-Log ("Could not restart app: " + $_.Exception.Message)
    Show-ErrorBox ("Update failed: " + $msg + "`n`nLog: " + $LogFile)
  }
  exit 1
}
