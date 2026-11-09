function Get-DongguanApiHealth($plan) {
    $owners=@(Get-CimInstance Win32_Process -ErrorAction Stop|Where-Object {$_.ExecutablePath -eq $plan.detectFile}|ForEach-Object {[int]$_.ProcessId})
    if(!$owners.Count){return $false}
    $ports=@(Get-NetTCPConnection -State Listen -ErrorAction Stop|Where-Object {$_.LocalPort -in @(23838,9528) -and $owners -contains [int]$_.OwningProcess})
    return $ports.Count -gt 0
}
function Install-DongguanApi($plan, [string]$archivePath) {
    $target=Assert-PlainPath $plan.installDirectory
    if((Get-CaSha256 $archivePath) -ne $plan.sha256){throw '兼容接口包校验失败'}
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=[IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        foreach($entry in $archive.Entries) {
            if(!$entry.Name){continue}
            if($entry.FullName -match '(^|[\/])\.\.([\/]|$)|:|(^[\/])|(?i)SZCAMonitor\.exe|(^|[\/])driver[\/]'){throw '兼容包包含禁止部署的文件'}
            $file=Assert-PlainPath ([IO.Path]::GetFullPath((Join-Path $target $entry.FullName)))
            if(!$file.StartsWith($target.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw '兼容包路径越界'}
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$file,$true)
        }
    } finally {$archive.Dispose()}
    if(@(Get-ChildItem -LiteralPath $target -Filter 'SZCAMonitor.exe' -Recurse -ErrorAction Stop).Count){throw '接口目录发现桌面助手，已拒绝启动'}
    $run=$currentUserRoot+'\Software\Microsoft\Windows\CurrentVersion\Run'
    [void](New-Item -Path $run -Force -ErrorAction Stop)
    [void](New-ItemProperty -LiteralPath $run -Name 'RpaDongguanCaApi' -PropertyType String -Value ('"'+$plan.detectFile+'" -open 1') -Force -ErrorAction Stop)
    if(!(Get-DongguanApiHealth $plan)) {
        $start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$plan.detectFile;$start.Arguments='-open 1';$start.WorkingDirectory=$target;$start.UseShellExecute=$false;$start.CreateNoWindow=$true
        $child=[Diagnostics.Process]::Start($start)
        for($attempt=0;$attempt -lt 20;$attempt++) {
            if(Get-DongguanApiHealth $plan){return @{code=0;apiHealthy=$true;monitorDeployed=$false}}
            if($child.HasExited){throw ('CA接口服务提前退出：'+$child.ExitCode)}
            Start-Sleep -Milliseconds 500
        }
        throw 'CA接口服务未监听23838或9528端口，未通过安装验证'
    }
    return @{code=0;apiHealthy=$true;monitorDeployed=$false}
}
