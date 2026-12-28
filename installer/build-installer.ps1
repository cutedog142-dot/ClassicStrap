param(
  [string]$Version = "1.0.1",
  [string]$NodeVersion = "v26.15.0"
)

# Builds the single-file ClassicStrap installer:
#   dist\ClassicStrap-Setup-<Version>.exe
# The installer embeds the launcher, local backend, UI, fonts and a portable Node.js runtime.

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$root = Split-Path -Parent $PSScriptRoot
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $csc)) { throw "csc.exe not found: $csc" }

$cache = Join-Path $PSScriptRoot "cache"
$build = Join-Path $PSScriptRoot "build"
$stage = Join-Path $build "stage"
$dist = Join-Path $root "dist"
New-Item -ItemType Directory -Force -Path $cache, $build, $dist | Out-Null

# 1) Portable Node.js runtime (official build, verified against SHASUMS256.txt)
$nodeExe = Join-Path $cache "node.exe"
$nodeLicense = Join-Path $cache "LICENSE-node.txt"
if (-not (Test-Path -LiteralPath $nodeExe)) {
  Write-Host "Downloading node.exe $NodeVersion win-x64..."
  Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$NodeVersion/win-x64/node.exe" -OutFile $nodeExe
}
if (-not (Test-Path -LiteralPath $nodeLicense)) {
  Write-Host "Downloading Node.js license..."
  Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/nodejs/node/$NodeVersion/LICENSE" -OutFile $nodeLicense
}

$sums = (Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$NodeVersion/SHASUMS256.txt").Content
$expected = $null
foreach ($line in ($sums -split "`r?`n")) {
  if ($line -match '^\s*([0-9a-fA-F]{64})\s+win-x64/node\.exe\s*$') { $expected = $Matches[1].ToLower(); break }
}
if (-not $expected) { throw "win-x64/node.exe hash not found in SHASUMS256.txt" }
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $nodeExe).Hash.ToLower()
if ($actual -ne $expected) {
  Remove-Item -LiteralPath $nodeExe -Force
  throw "node.exe SHA256 mismatch: $actual != $expected"
}
Write-Host "node.exe $NodeVersion OK (sha256 verified): $actual"

Push-Location $root
try {
  # 2) Launcher (shell with splash + bundled node lookup)
  Write-Host "Compiling ClassicStrap.exe..."
  & $csc /nologo /target:winexe /codepage:65001 /win32icon:assets\classicstrap.ico /out:ClassicStrap.exe `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll ClassicStrap.cs
  if ($LASTEXITCODE -ne 0) { throw "ClassicStrap.exe build failed" }

  # 3) Uninstaller
  Write-Host "Compiling Uninstall.exe..."
  & $csc /nologo /target:winexe /codepage:65001 /win32icon:assets\classicstrap.ico /win32manifest:installer\app.manifest /out:installer\build\Uninstall.exe `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Management.dll /r:System.Web.Extensions.dll /r:System.Core.dll installer\Uninstall.cs
  if ($LASTEXITCODE -ne 0) { throw "Uninstall.exe build failed" }

  # 4) Stage payload
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $stage "assets") | Out-Null

  Copy-Item -LiteralPath "server.js" -Destination $stage
  Copy-Item -LiteralPath "index.html" -Destination $stage
  Copy-Item -LiteralPath "classicstrap-registry.ps1" -Destination $stage
  Copy-Item -LiteralPath "ClassicStrap.exe" -Destination $stage
  Copy-Item -LiteralPath $nodeExe -Destination (Join-Path $stage "node.exe")
  Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $stage "LICENSE-node.txt")
  Copy-Item -LiteralPath "installer\build\Uninstall.exe" -Destination $stage
  Copy-Item -LiteralPath "fonts" -Destination (Join-Path $stage "fonts") -Recurse
  foreach ($f in "classicstrap.ico", "icon-256.png", "icon-512.png", "icon.svg") {
    Copy-Item -LiteralPath (Join-Path "assets" $f) -Destination (Join-Path $stage "assets")
  }

  # 5) Payload ZIP
  Write-Host "Packing payload.zip..."
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $payload = Join-Path $build "payload.zip"
  if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload -Force }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $payload, [System.IO.Compression.CompressionLevel]::Optimal, $false)

  # 6) Single-file installer with the payload embedded as a managed resource
  $setupRel = "dist\ClassicStrap-Setup-$Version.exe"
  Write-Host "Compiling $setupRel ..."
  & $csc /nologo /target:winexe /codepage:65001 /win32icon:assets\classicstrap.ico /win32manifest:installer\app.manifest /out:$setupRel `
    "/resource:installer\build\payload.zip,ClassicStrap.payload.zip" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Management.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:System.Core.dll installer\Setup.cs
  if ($LASTEXITCODE -ne 0) { throw "Setup build failed" }
}
finally {
  Pop-Location
}

$setup = Join-Path $dist "ClassicStrap-Setup-$Version.exe"
$sizeMb = [Math]::Round((Get-Item -LiteralPath $setup).Length / 1MB, 1)
Write-Host "Built: $setup ($sizeMb MB)"
