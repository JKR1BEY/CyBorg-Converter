param(
  [int]$WaitPid = 0,
  [string]$AssetPath = '',
  [string]$Mode = 'installed',
  [string]$TargetExe = '',
  [string]$Version = '',
  [string]$ResultFile = '',
  [string]$LogFile = '',
  [string]$IntegrityAlgorithm = 'sha256',
  [string]$IntegrityValue = '',
  [long]$ExpectedSize = 0,
  [switch]$NoRestart,
  [switch]$NoUi,
  [switch]$ElevatedChild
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

function Write-Result([string]$status, [string]$message, [string]$detail = '') {
  try {
    $dir = Split-Path -Parent $ResultFile
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $obj = @{
      status = $status
      message = $message
      detail = $detail
      version = $Version
      time = (Get-Date).ToString('o')
      logFile = $LogFile
    }
    $json = $obj | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($ResultFile, $json, (New-Object System.Text.UTF8Encoding($false)))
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

function Wait-ProcessExit([int]$procId, [int]$timeoutSeconds) {
  if ($procId -le 0) { return $true }
  $deadline = (Get-Date).AddSeconds($timeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if (-not $p) { return $true }
    Start-Sleep -Milliseconds 250
  }
  return $false
}

function Start-TargetApp {
  if ($NoRestart) { return }
  if (-not $TargetExe -or -not (Test-Path -LiteralPath $TargetExe)) {
    throw "App executable not found after update: $TargetExe"
  }
  Write-Log "Starting app: $TargetExe"
  $dir = Split-Path -Parent $TargetExe
  Start-Process -FilePath $TargetExe -WorkingDirectory $dir | Out-Null
}

function Find-InstalledExe {
  $targetLeaf = ''
  if ($TargetExe) {
    try { $targetLeaf = Split-Path -Leaf $TargetExe } catch { }
  }
  $candidates = New-Object System.Collections.Generic.List[string]
  $addCandidate = {
    param([string]$p)
    if (-not $p) { return }
    $p = $p.Trim().Trim('"')
    if (-not $p) { return }
    if (-not (Test-Path -LiteralPath $p)) { return }
    if (-not $p.ToLowerInvariant().EndsWith('.exe')) { return }
    if ($candidates -notcontains $p) { $candidates.Add($p) }
  }

  $roots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
  )
  foreach ($root in $roots) {
    try {
      $keys = Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue
      foreach ($key in $keys) {
        $p = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
        if (-not $p) { continue }
        $displayName = [string]$p.DisplayName
        $icon = [string]$p.DisplayIcon
        if ($icon) {
          $cand = ($icon -replace ',\s*-?\d+\s*$', '').Trim().Trim('"')
          if ($cand -and (Test-Path -LiteralPath $cand)) {
            $leaf = Split-Path -Leaf $cand
            if ($targetLeaf -and $leaf -ieq $targetLeaf) { & $addCandidate $cand }
            elseif (-not $targetLeaf -and $displayName -match '(?i)converter') { & $addCandidate $cand }
          }
        }
        $loc = [string]$p.InstallLocation
        if ($loc) {
          $loc = $loc.Trim().Trim('"')
          if ($loc -and (Test-Path -LiteralPath $loc)) {
            if ($loc.ToLowerInvariant().EndsWith('.exe')) {
              & $addCandidate $loc
            } else {
              $exes = Get-ChildItem -LiteralPath $loc -Filter '*.exe' -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -notmatch '(?i)unins|elevate|update' }
              foreach ($exe in $exes) {
                if ($targetLeaf -and $exe.Name -ieq $targetLeaf) { & $addCandidate $exe.FullName }
                elseif (-not $targetLeaf -and $displayName -match '(?i)converter') { & $addCandidate $exe.FullName }
              }
            }
          }
        }
      }
    } catch { }
  }

  if ($candidates.Count -eq 0 -and $targetLeaf) {
    # Last resort: look next to the default per-user Programs folder.
    $programs = Join-Path $env:LOCALAPPDATA 'Programs'
    if (Test-Path -LiteralPath $programs) {
      try {
        $found = Get-ChildItem -LiteralPath $programs -Recurse -Filter $targetLeaf -File -ErrorAction SilentlyContinue |
          Select-Object -First 1
        if ($found) { & $addCandidate $found.FullName }
      } catch { }
    }
  }

  if ($candidates.Count -gt 0) {
    $best = $candidates |
      ForEach-Object {
        try { $item = Get-Item -LiteralPath $_ -ErrorAction Stop; [PSCustomObject]@{ Path = $item.FullName; Time = $item.LastWriteTimeUtc } } catch { }
      } |
      Where-Object { $_ } |
      Sort-Object Time -Descending |
      Select-Object -First 1
    if ($best) { return $best.Path }
  }
  if ($TargetExe -and (Test-Path -LiteralPath $TargetExe)) { return $TargetExe }
  return ''
}

function Invoke-Setup([string]$installerPath) {
  $argList = @('--updated', '/S')
  $proc = $null
  try {
    Write-Log "Running installer directly: $installerPath"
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
    Write-Log "Backup created: $backup"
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

try {
  Write-Log ("Helper started: mode=" + $Mode + " version=" + $Version + " pid=" + $WaitPid + " asset=" + $AssetPath)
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

  if (-not (Wait-ProcessExit $WaitPid 60)) {
    Write-Log "App still running after 60s; trying to stop pid $WaitPid"
    try { Stop-Process -Id $WaitPid -Force -ErrorAction SilentlyContinue } catch { }
    Start-Sleep -Milliseconds 800
    if (-not (Wait-ProcessExit $WaitPid 5)) { throw "Could not stop the running app process." }
  }
  Write-Log "Previous app process exited"

  if ($Mode -eq 'portable') {
    $childHandled = Apply-Portable
    if ($childHandled) {
      Write-Log "Elevated helper completed the replacement"
      exit 0
    }
    Write-Result 'success' ("Updated to " + $Version) ''
    Start-TargetApp
    if ($script:BackupPath -and (Test-Path -LiteralPath $script:BackupPath)) {
      try { Remove-Item -LiteralPath $script:BackupPath -Force -ErrorAction SilentlyContinue } catch { }
    }
  } else {
    Invoke-Setup $AssetPath
    Write-Log "Installer completed"
    $found = ''
    for ($i = 0; $i -lt 20 -and -not $found; $i++) {
      Start-Sleep -Milliseconds 400
      $found = Find-InstalledExe
      if ($found -and -not (Test-Path -LiteralPath $found)) { $found = '' }
    }
    if ($found) { $TargetExe = $found } else { throw "Installed app executable not found after setup." }
    Write-Result 'success' ("Updated to " + $Version) ''
    Start-TargetApp
  }
  Write-Log "Update succeeded"
  exit 0
} catch {
  $msg = $_.Exception.Message
  Write-Log ("ERROR: " + $msg)
  Write-Log ($_.Exception.ToString())
  if ($Mode -eq 'portable') { Restore-Backup | Out-Null }
  Write-Result 'error' $msg ($_.Exception.ToString())
  Show-ErrorBox ("Update failed: " + $msg + "`n`nThe previous version was kept.`nLog: " + $LogFile)
  try { Start-TargetApp } catch { Write-Log ("Could not restart app: " + $_.Exception.Message) }
  exit 1
}
