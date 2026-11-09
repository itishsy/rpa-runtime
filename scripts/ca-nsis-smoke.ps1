$ErrorActionPreference='Stop'
$testRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Add-Type -TypeDefinition (Get-Content -LiteralPath (Join-Path $testRoot 'src/ca-no-reboot.cs') -Raw)
. (Join-Path $testRoot 'src/ca-wizard.ps1')
[CaNoReboot]::Initialize()
$fixture=Join-Path $testRoot 'artifacts/ca-nsis-test.exe'
$resultFile=Join-Path $testRoot 'artifacts/ca-nsis-test-result.txt'
$installMarker=Join-Path $testRoot 'artifacts/ca-nsis-install-clicked.txt'
foreach($file in @($resultFile,$installMarker)){if(Test-Path -LiteralPath $file){Remove-Item -LiteralPath $file}}
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$fixture;$start.UseShellExecute=$false
$child=[Diagnostics.Process]::Start($start)
try { $result=Invoke-CaWizardLoop $child @{windowTitles=@('RPA CA NSIS Test');timeoutSeconds=15;ignoreProcessNames=@()} install; if($result.code -ne 0 -or $result.wizardClicks -ne 3 -or !(Test-Path -LiteralPath $installMarker) -or (Get-Content -LiteralPath $resultFile -Raw) -ne 'deferred'){throw 'NSIS安装确认或稍后重启/完成步骤未通过'}; $result|ConvertTo-Json -Compress }
finally {if(!$child.HasExited){$child.Kill()};$child.Dispose()}
