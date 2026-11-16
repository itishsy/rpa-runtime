$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../src/ca-cleanup.ps1')
$file='C:\Windows\SysWOW64\GEUU20052.exe'
$registry='HKLM:\Software\Microsoft\Cryptography\Defaults\Provider\HaiTai Cryptographic Service Provider 20052'
$plan=@{id='test';name='Test';cleanupDirs=@();cleanupRegistry=@();shortcutRoots=@();pathVariables=@{};verificationFiles=@($file);verificationRegistry=@($registry)}
function Assert-PlainPath([string]$path){return $path}
function Test-Path {param($LiteralPath,$ErrorAction);return $LiteralPath -in @($file,$registry)}
function Get-Product($key){return $false}
function Get-CimInstance {param($ClassName,$ErrorAction);return @()}
function Get-ScheduledTask {param($ErrorAction);return @()}
function Remove-Item {throw 'Read-only vendor inspection attempted deletion'}
function Remove-ItemProperty {throw 'Read-only vendor inspection attempted registry deletion'}
$report=Get-CaRemovalReport $plan
if(!$report.installed -or !$report.residue -or $report.remaining.Count -ne 2){throw 'Fixed vendor files and registry residue were not detected'}
if(!@($report.remaining|Where-Object {$_.kind -eq '程序文件' -and $_.item -eq $file}).Count){throw 'Missing system file residue'}
if(!@($report.remaining|Where-Object {$_.kind -eq '注册表' -and $_.item -eq $registry}).Count){throw 'Missing provider registry residue'}
'ok'
