$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../src/ca-cleanup.ps1')
# Pure policy test: all mutating operations are mocked; no CA or Windows registrations are touched.
function Assert-PlainPath([string]$value) {if($value -match 'junction'){throw 'linked path'};return $value}
$plan=ConvertFrom-Json '{"cleanupDirs":["C:\\CA Vendor\\Product"],"pathVariables":{"APPDATA":"C:\\Users\\Original\\AppData\\Roaming"}}'
foreach($command in @('"C:\CA Vendor\Product\agent.exe" /autostart','C:\CA Vendor\Product\agent.exe /s')) {
 if(!(Test-CaOwnedExecutable $command $plan)){throw 'Owned executable was not recognized'}
}
foreach($command in @('"C:\CA Vendor\Product-other\agent.exe"','"C:\Windows\System32\svchost.exe" /k product','cmd.exe /c C:\CA Vendor\Product\agent.exe','')) {
 if(Test-CaOwnedExecutable $command $plan){throw 'Unrelated executable was accepted'}
}
if((Get-CaExecutable '"%APPDATA%\Product\agent.exe" /s' $plan) -ne 'C:\Users\Original\AppData\Roaming\Product\agent.exe'){throw 'Original user environment was not expanded'}
$rejected=$false
try {[void](Test-CaOwnedExecutable '"C:\CA Vendor\Product\junction\agent.exe"' $plan)} catch {$rejected=$true}
if(!$rejected){throw 'Linked executable was accepted'}
$currentUserRoot='Registry::HKEY_USERS\S-1-original'
if((Get-CaRegistryPath 'HKCU:\Software\Vendor\Product') -ne 'Registry::HKEY_USERS\S-1-original\Software\Vendor\Product'){throw 'Wrong user registry selected'}
$plan|Add-Member cleanupRegistry @()
$plan|Add-Member shortcutRoots @()
$plan|Add-Member id 'fixture'
$plan|Add-Member name 'Fixture CA'
function Test-Path {param($LiteralPath,$ErrorAction);return $false}
function Get-Product($key) {return $false}
function Get-CimInstance {
 param($ClassName,$ErrorAction)
 if($ClassName -eq 'Win32_Process'){return @([pscustomobject]@{Name='owned.exe';ProcessId=1;ExecutablePath='C:\CA Vendor\Product\owned.exe'},[pscustomobject]@{Name='other.exe';ProcessId=2;ExecutablePath='C:\Other\other.exe'})}
 if($ClassName -eq 'Win32_Service'){return @([pscustomobject]@{Name='FixtureService';PathName='"C:\CA Vendor\Product\service.exe" /service'})}
}
function Get-ScheduledTask {param($ErrorAction);return @([pscustomobject]@{TaskName='FixtureTask';TaskPath='\';Actions=@(@{Execute='"C:\CA Vendor\Product\task.exe"'})})}
$report=Get-CaRemovalReport $plan
if(!$report.verified -or !$report.residue -or $report.remaining.Count -ne 3){throw 'Processes, services and tasks were not fully reported'}
if(@($report.remaining|Where-Object {$_.item -match 'other.exe'}).Count){throw 'Unrelated process was reported as residue'}
$plan|Add-Member verificationDirs @('C:\CA Child\ESKey')
$plan|Add-Member verificationUninstallKeys @('child-uninstall-key')
if(!(Test-CaOwnedExecutable '"C:\CA Child\ESKey\agent.exe"' $plan)){throw 'Child driver integrations were missed'}
function Get-Product($key) {return $key -eq 'child-uninstall-key'}
$report=Get-CaRemovalReport $plan
if(!$report.installed -or !@($report.remaining|Where-Object {$_.kind -eq '产品卸载项' -and $_.item -eq 'child-uninstall-key'}).Count){throw 'Child uninstall registration was missed'}
function Get-ScheduledTask {param($ErrorAction);throw 'denied check'}
$failed=$false
try {[void](Get-CaRemovalReport $plan)} catch {$failed=$true}
if(!$failed){throw 'Failed inspection was treated as clean'}
function Get-CaInventory($plan) {
 return @(
  @{kind='计划任务';object=@{Actions=@(@{Execute='"C:\CA Vendor\Product\agent.exe"'})}},
  @{kind='计划任务';object=@{Actions=@(@{Execute='"C:\CA Vendor\Product\agent.exe"'},@{Execute='"C:\Other\agent.exe"'})}}
 )
}
$script:removed=0
function Unregister-ScheduledTask {param($InputObject,$Confirm,$ErrorAction);$script:removed++}
Clear-CaOwnedIntegration $plan
if($script:removed -ne 1){throw 'Mixed ownership task was removed'}
'ok'
