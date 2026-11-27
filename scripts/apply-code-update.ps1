$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
if (Get-Process -Name 'rpa-runtime' -ErrorAction SilentlyContinue) { throw 'Please exit RPA Runtime from its tray menu before applying the update.' }
$picker = New-Object System.Windows.Forms.OpenFileDialog
$picker.Title = 'Select the installed rpa-runtime.exe'
$picker.Filter = 'RPA Runtime|rpa-runtime.exe'
if ($picker.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }
$runtimeExecutable = [IO.Path]::GetFullPath($picker.FileName)
if ([IO.Path]::GetFileName($runtimeExecutable) -ne 'rpa-runtime.exe') { throw 'Select rpa-runtime.exe.' }
$runtimeInstall = [IO.Path]::GetDirectoryName($runtimeExecutable)
$runtimeArchive = Join-Path $runtimeInstall 'resources\app.asar'
if (-not (Test-Path -LiteralPath $runtimeArchive -PathType Leaf)) { throw 'The selected installation does not contain resources\app.asar.' }
$sourceArchive = Join-Path $PSScriptRoot 'app.asar'
$expectedHash = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'app.asar.sha256') -Raw).Trim()
if ((Get-FileHash -LiteralPath $sourceArchive -Algorithm SHA256).Hash -ne $expectedHash) { throw 'Update archive SHA256 verification failed.' }
$backupArchive = $runtimeArchive + '.backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
Copy-Item -LiteralPath $runtimeArchive -Destination $backupArchive
try {
    Copy-Item -LiteralPath $sourceArchive -Destination $runtimeArchive -Force
    if ((Get-FileHash -LiteralPath $runtimeArchive -Algorithm SHA256).Hash -ne $expectedHash) { throw 'Copied archive SHA256 verification failed.' }
} catch {
    Copy-Item -LiteralPath $backupArchive -Destination $runtimeArchive -Force
    throw
}
Write-Host ('RPA Runtime updated. Backup: ' + $backupArchive)
Write-Host 'Existing native resources, executor files and user settings are retained. You can restart RPA Runtime.'
