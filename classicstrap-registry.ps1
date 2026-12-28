param(
  [Parameter(Mandatory=$true)][ValidateSet("status","register","unregister")][string]$Action,
  [string]$ExePath = "",
  [string]$BackupPath = ""
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$protocols = @("roblox-player", "roblox")
$base = "HKCU:\Software\Classes"

function Get-CommandValue([string]$proto) {
  $key = Join-Path $base "$proto\shell\open\command"
  if (-not (Test-Path -LiteralPath $key)) { return $null }
  $item = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue
  if ($null -eq $item) { return $null }
  $v = $item."(default)"
  if ($null -eq $v) { return $null }
  return [string]$v
}

function Set-CommandValue([string]$proto, [string]$value) {
  $key = Join-Path $base "$proto\shell\open\command"
  if (-not (Test-Path -LiteralPath $key)) {
    New-Item -Path $key -Force | Out-Null
  }
  Set-Item -Path $key -Value $value
}

function Get-CommandKind([object]$cmd) {
  if ($null -eq $cmd) { return "missing" }
  $s = [string]$cmd
  if ([string]::IsNullOrWhiteSpace($s)) { return "missing" }
  if ($s -match "ClassicStrap\.exe") { return "classicstrap" }
  if ($s -match "Voidstrap\.exe") { return "voidstrap" }
  if ($s -match "Bloxstrap") { return "bloxstrap" }
  if ($s -match "Fishstrap") { return "fishstrap" }
  if ($s -match "RobloxPlayer") { return "roblox" }
  return "other"
}

function Read-Backup([string]$path) {
  if (-not $path) { return $null }
  if (-not (Test-Path -LiteralPath $path)) { return $null }
  try {
    $raw = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
    return ($raw | ConvertFrom-Json)
  } catch {
    return $null
  }
}

$restored = 0

if ($Action -eq "register") {
  if ([string]::IsNullOrWhiteSpace($ExePath)) { throw "ExePath is required for register" }
  $exeFull = [System.IO.Path]::GetFullPath($ExePath)
  if (-not (Test-Path -LiteralPath $exeFull)) { throw "ClassicStrap.exe not found: $exeFull" }

  $backup = Read-Backup $BackupPath
  if ($null -eq $backup) {
    $prev = @{}
    foreach ($p in $protocols) {
      $prev[$p] = @{ command = (Get-CommandValue $p) }
    }
    $backup = @{
      createdAt = (Get-Date).ToString("o")
      exePath = $exeFull
      protocols = $prev
    }
    if (-not [string]::IsNullOrWhiteSpace($BackupPath)) {
      $dir = Split-Path -Parent $BackupPath
      if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
      }
      $json = $backup | ConvertTo-Json -Depth 6
      [System.IO.File]::WriteAllText($BackupPath, $json, (New-Object System.Text.UTF8Encoding($false)))
    }
  }

  $cmd = '"' + $exeFull + '" -player "%1"'
  foreach ($p in $protocols) {
    Set-CommandValue $p $cmd
  }
}

if ($Action -eq "unregister") {
  $backup = Read-Backup $BackupPath
  if ($null -ne $backup) {
    foreach ($p in $protocols) {
      $cur = Get-CommandValue $p
      if ((Get-CommandKind $cur) -eq "classicstrap") {
        $prop = $null
        if ($null -ne $backup.protocols) {
          $prop = $backup.protocols.PSObject.Properties[$p]
        }
        if ($null -ne $prop -and $null -ne $prop.Value) {
          $oldCmd = [string]$prop.Value.command
          if (-not [string]::IsNullOrWhiteSpace($oldCmd)) {
            Set-CommandValue $p $oldCmd
            $restored++
          }
        }
      }
    }
  }
  if (-not [string]::IsNullOrWhiteSpace($BackupPath) -and (Test-Path -LiteralPath $BackupPath)) {
    Remove-Item -LiteralPath $BackupPath -Force -ErrorAction SilentlyContinue
  }
}

$res = @{}
foreach ($p in $protocols) {
  $c = Get-CommandValue $p
  $res[$p] = @{ command = $c; kind = (Get-CommandKind $c) }
}

$out = @{
  ok = $true
  action = $Action
  restored = $restored
  backupAvailable = [bool](-not [string]::IsNullOrWhiteSpace($BackupPath) -and (Test-Path -LiteralPath $BackupPath))
  protocols = $res
}

$out | ConvertTo-Json -Depth 6 -Compress
