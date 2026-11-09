$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../src/ca-cleanup.ps1')
function Assert-PlainPath([string]$target) {
    $path=[IO.Path]::GetFullPath($target)
    if(!$path.StartsWith($testRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Test path escaped fixture'}
    return $path
}
$testRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot ('../artifacts/empty-cleanup-'+[Guid]::NewGuid().ToString('N'))))
$empty=Join-Path $testRoot 'empty'
$shared=Join-Path $testRoot 'shared'
[IO.Directory]::CreateDirectory((Join-Path $empty 'NETCA_Devices/nested'))|Out-Null
[IO.Directory]::CreateDirectory((Join-Path $shared 'OtherProduct'))|Out-Null
[IO.Directory]::CreateDirectory((Join-Path $shared 'EmptyChild'))|Out-Null
$file=Join-Path $shared 'OtherProduct/keep.dll'
[IO.File]::WriteAllText($file,'another product')
try {
    Clear-CaEmptyDirectories @($empty,$shared,(Join-Path $testRoot 'missing'))
    if(Test-Path -LiteralPath $empty){throw 'Empty NETCA tree was retained'}
    if(Test-Path -LiteralPath (Join-Path $shared 'EmptyChild')){throw 'Empty nested directory was retained'}
    if([IO.File]::ReadAllText($file) -ne 'another product'){throw 'Shared product was changed'}
    'ok'
} finally {
    if($testRoot.StartsWith([IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../artifacts'))+'\',[StringComparison]::OrdinalIgnoreCase)){Remove-Item -LiteralPath $testRoot -Force -Recurse}
}
