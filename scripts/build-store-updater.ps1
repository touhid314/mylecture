param([string]$Output)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
if (-not $Output) { $Output = Join-Path $repoRoot 'electron\native\StoreUpdater.exe' }
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$metadata = Join-Path $env:WINDIR 'System32\WinMetadata'
$runtime = Get-ChildItem (Join-Path $env:WINDIR 'Microsoft.NET\assembly\GAC_MSIL\System.Runtime') -Filter System.Runtime.dll -Recurse | Select-Object -First 1 -ExpandProperty FullName
New-Item -ItemType Directory -Path (Split-Path $Output -Parent) -Force | Out-Null
& $compiler /nologo /target:exe /platform:x64 "/out:$Output" "/r:$metadata\Windows.Foundation.winmd" "/r:$metadata\Windows.Services.winmd" "/r:$metadata\Windows.ApplicationModel.winmd" "/r:$runtime" /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll (Join-Path $repoRoot 'build\store-updater\StoreUpdater.cs')
if ($LASTEXITCODE -ne 0) { throw 'Store update helper compilation failed.' }
