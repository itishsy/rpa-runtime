$ErrorActionPreference='Stop'
$testRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Add-Type -TypeDefinition (Get-Content -LiteralPath (Join-Path $testRoot 'src/ca-no-reboot.cs') -Raw)
. (Join-Path $testRoot 'src/ca-wizard.ps1')
[CaNoReboot]::Initialize()
$fixture=Join-Path $testRoot ('artifacts/ca-vcl-test-'+[Guid]::NewGuid().ToString('N')+'.exe')
Add-Type -TypeDefinition (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'fixtures/ca-vcl-wizard.cs') -Raw -Encoding UTF8) -OutputAssembly $fixture -OutputType WindowsApplication
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$fixture;$start.UseShellExecute=$false
$child=[Diagnostics.Process]::Start($start)
try {
    $result=Invoke-CaWizardLoop $child @{windowTitles=@('RPA CA VCL Test');timeoutSeconds=25;ignoreProcessNames=@()} install
    if($result.code -ne 0 -or $result.wizardClicks -ne 7 -or !$result.restartDeferred -or !$result.rebootBlocked){throw ('VCL wizard failed: '+($result|ConvertTo-Json -Compress))}
    $result|ConvertTo-Json -Compress
} finally {if(!$child.HasExited){$child.Kill();$child.WaitForExit()};$child.Dispose();Remove-Item -LiteralPath $fixture -ErrorAction SilentlyContinue}
