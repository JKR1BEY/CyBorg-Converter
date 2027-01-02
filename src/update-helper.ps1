# Updates the Portable build only: waits for the app to exit, swaps its exe, and starts it again.
# The installed build is updated by its own installer (electron-updater, src/autoupdate.js).
param(
  [int]$WaitPid = 0,
  [string]$AssetPath = '',
  [string]$TargetExe = '',
  [string]$RunningExe = '',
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
   ShowWindow=0 matters: without it Windows opens a Terminal window for the helper
   (-WindowStyle Hidden does not stop it), and closing that window kills the update.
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
      @('-TargetExe', $TargetExe),
      @('-RunningExe', $RunningExe),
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
      $startup = New-CimInstance -CimClass (Get-CimClass -ClassName Win32_ProcessStartup) -ClientOnly -Property @{ ShowWindow = [uint16]0 }
      $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmdLine; CurrentDirectory = $cwd; ProcessStartupInformation = $startup } -ErrorAction Stop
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
        $startup2 = ([wmiclass]'Win32_ProcessStartup').CreateInstance()
        $startup2.ShowWindow = 0
        $r2 = $cls.Create($cmdLine, $cwd, $startup2)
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
    '-TargetExe', $TargetExe,
    '-RunningExe', $RunningExe,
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
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $p = Start-Process -FilePath $powershell -ArgumentList $argString -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop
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
  Write-Log ("Helper started: version=" + $Version + " pid=" + $WaitPid + " target=" + $TargetExe + " running=" + $RunningExe + " asset=" + $AssetPath)
  Assert-UpdateFile

  if (-not (Wait-AllAppProcessesExit)) {
    throw "Could not wait for previous app processes to exit."
  }
  Write-Log "Previous app processes exited"

  if (Apply-Portable) {
    Write-Log "Elevated helper completed the replacement"
    exit 0
  }
  Start-TargetApp
  Remove-BackupIfPresent
  Write-Result 'success' ("Updated to " + $Version) ''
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
  Restore-Backup | Out-Null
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
