# These helpers run only in the elevated CA operation helper, after the vendor uninstaller exits.
function Get-CaExecutable([string]$command, $plan) {
    $text=$command.Trim()
    foreach($key in $plan.pathVariables.PSObject.Properties) {
        $replacement=[string]$key.Value
        $evaluate={param($match) $replacement}.GetNewClosure()
        $text=[regex]::Replace($text,'(?i)%'+[regex]::Escape($key.Name)+'%', [System.Text.RegularExpressions.MatchEvaluator]$evaluate)
    }
    $text=[Environment]::ExpandEnvironmentVariables($text)
    if($text -match '^"([^"]+)"'){return $Matches[1]}
    if($text -match '^(.*?\.(?:exe|cmd|bat|ps1))(?:\s|$)'){return $Matches[1]}
    return ''
}
function Test-CaOwnedExecutable([string]$command, $plan) {
    $file=Get-CaExecutable $command $plan
    foreach($root in @($plan.cleanupDirs)+@($plan.verificationDirs)|Where-Object {$_}) {
        if($file.StartsWith($root.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){[void](Assert-PlainPath $file);return $true}
    }
    return $false
}
function Get-CaRegistryPath([string]$key) {
    if($key.StartsWith('HKCU:',[StringComparison]::OrdinalIgnoreCase)){return $key -replace '^HKCU:',$currentUserRoot}
    return $key
}
function Get-CaInventory($plan) {
    $items=@()
    foreach($root in @($plan.cleanupDirs)+@($plan.verificationDirs)|Where-Object {$_}) {if(Test-Path -LiteralPath $root -ErrorAction Stop){$items+=@{kind='目录';item=$root}}}
    foreach($key in @($plan.cleanupRegistry)+@($plan.verificationRegistry)|Where-Object {$_}) {if(Test-Path -LiteralPath (Get-CaRegistryPath $key) -ErrorAction Stop){$items+=@{kind='注册表';item=$key}}}
    foreach($file in @($plan.detectFile,$plan.uninstallFile)+@($plan.verificationFiles)|Select-Object -Unique) {if($file -and (Test-Path -LiteralPath $file -ErrorAction Stop)){$items+=@{kind='程序文件';item=$file}}}
    foreach($key in @($plan.productCode,$plan.uninstallKey)+@($plan.verificationUninstallKeys)) {if($key -and (Get-Product $key)){$items+=@{kind='产品卸载项';item=$key}}}
    foreach($root in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')) {
        $resolved=Get-CaRegistryPath $root
        if(!(Test-Path -LiteralPath $resolved -ErrorAction Stop)){continue}
        foreach($key in @(Get-ChildItem -LiteralPath $resolved -ErrorAction Stop)) {
            $values=Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction Stop
            $location=[string]$values.InstallLocation
            $owned=($location -and (Test-CaOwnedExecutable ('"'+$location.TrimEnd('\')+'\__ca_location_check__.exe"') $plan))
            foreach($command in @($values.UninstallString,$values.QuietUninstallString,$values.DisplayIcon)) {
                if($command -and (Test-CaOwnedExecutable ([string]$command -replace ',\s*-?\d+$','') $plan)){$owned=$true}
            }
            if($owned){$items+=@{kind='关联卸载项';item=($root+'\'+$key.PSChildName);path=$key.PSPath}}
        }
    }
    foreach($proc in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
        if($proc.ExecutablePath -and ((Test-CaOwnedExecutable ('"'+$proc.ExecutablePath+'"') $plan) -or @($plan.verificationFiles) -contains $proc.ExecutablePath)){$items+=@{kind='进程';item=($proc.Name+' ['+$proc.ProcessId+']')}}
        elseif(!$proc.ExecutablePath -and $plan.wizard.ignoreProcessNames -contains $proc.Name){$items+=@{kind='进程归属无法确认';item=$proc.Name}}
    }
    foreach($service in @(Get-CimInstance Win32_Service -ErrorAction Stop)) {
        if(Test-CaOwnedExecutable $service.PathName $plan){$items+=@{kind='服务';item=$service.Name;object=$service}}
    }
    foreach($root in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Run','HKLM:\Software\Microsoft\Windows\CurrentVersion\Run','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run','HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce','HKLM:\Software\Microsoft\Windows\CurrentVersion\RunOnce')) {
        $resolved=Get-CaRegistryPath $root
        if(!(Test-Path -LiteralPath $resolved -ErrorAction Stop)){continue}
        $registry=Get-Item -LiteralPath $resolved -ErrorAction Stop
        foreach($name in $registry.GetValueNames()) {
            $value=$registry.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if($value -is [string] -and (Test-CaOwnedExecutable $value $plan)){$items+=@{kind='启动项';item=($root+'\'+$name);path=$resolved;name=$name}}
        }
    }
    foreach($task in @(Get-ScheduledTask -ErrorAction Stop)) {
        if(@($task.Actions|Where-Object {Test-CaOwnedExecutable $_.Execute $plan}).Count){$items+=@{kind='计划任务';item=($task.TaskPath+$task.TaskName);object=$task}}
    }
    $shell=New-Object -ComObject WScript.Shell
    try {
        foreach($root in $plan.shortcutRoots) {
            if(!(Test-Path -LiteralPath $root -ErrorAction Stop)){continue}
            foreach($file in @(Get-ChildItem -LiteralPath $root -Filter '*.lnk' -File -Recurse -Force -ErrorAction Stop)) {
                if($file.Attributes -band [IO.FileAttributes]::ReparsePoint){continue}
                $link=$shell.CreateShortcut($file.FullName)
                if(Test-CaOwnedExecutable ('"'+$link.TargetPath+'"') $plan){$items+=@{kind='快捷方式';item=$file.FullName}}
            }
        }
    } finally {[void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell)}
    return $items
}
function Get-CaRemovalReport($plan) {
    $remaining=@(Get-CaInventory $plan|ForEach-Object {@{kind=$_.kind;item=$_.item}})
    $installed=@($remaining|Where-Object {$_.kind -in @('程序文件','产品卸载项','关联卸载项')}).Count -gt 0
    return @{id=$plan.id;name=$plan.name;verified=$true;installed=$installed;residue=($remaining.Count -gt 0);remaining=$remaining}
}
function Clear-CaEmptyDirectories($roots) {
    # Shared NETCA may contain other products: remove empty directories only,
    # bottom-up and without -Recurse on deletion. A concurrent new file prevents removal.
    foreach($root in $roots) {
        [void](Assert-PlainPath $root)
        if(!(Test-Path -LiteralPath $root -ErrorAction Stop)){continue}
        $children=@(Get-ChildItem -LiteralPath $root -Force -Recurse -ErrorAction Stop)
        if(@($children|Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint}).Count){throw '残留目录包含链接，已停止清理'}
        $directories=@($children|Where-Object {$_.PSIsContainer}|Sort-Object {$_.FullName.Length} -Descending)
        foreach($directory in @($directories|ForEach-Object {$_.FullName})+@($root)) {
            [void](Assert-PlainPath $directory)
            if(@(Get-ChildItem -LiteralPath $directory -Force -ErrorAction Stop).Count -eq 0){[IO.Directory]::Delete($directory,$false)}
        }
    }
}
function Clear-CaOwnedIntegration($plan) {
    # Remove only registrations whose executable is inside this product's declared directories.
    foreach($item in @(Get-CaInventory $plan)) {
        switch($item.kind) {
            '服务' {
                $service=$item.object
                if($service.State -ne 'Stopped') {
                    $result=Invoke-CimMethod -InputObject $service -MethodName StopService -ErrorAction Stop
                    if($result.ReturnValue -notin @(0,6)){throw ('无法停止CA服务：'+$service.Name)}
                    $status=Get-Service -Name ([Management.Automation.WildcardPattern]::Escape($service.Name)) -ErrorAction Stop
                    $status.WaitForStatus([ServiceProcess.ServiceControllerStatus]::Stopped,[TimeSpan]::FromSeconds(15))
                    $status.Dispose()
                }
                $result=Invoke-CimMethod -InputObject $service -MethodName Delete -ErrorAction Stop
                if($result.ReturnValue -ne 0){throw ('无法删除CA服务：'+$service.Name)}
            }
            '启动项' {
                $value=(Get-Item -LiteralPath $item.path -ErrorAction Stop).GetValue($item.name)
                if($value -is [string] -and (Test-CaOwnedExecutable $value $plan)){Remove-ItemProperty -LiteralPath $item.path -Name $item.name -ErrorAction Stop}
            }
            '计划任务' {
                # Mixed actions may also belong to another application: report, do not remove.
                if(@($item.object.Actions|Where-Object {!(Test-CaOwnedExecutable $_.Execute $plan)}).Count -eq 0){Unregister-ScheduledTask -InputObject $item.object -Confirm:$false -ErrorAction Stop}
            }
            '关联卸载项' {Remove-Item -LiteralPath $item.path -Recurse -Force -ErrorAction Stop}
            '快捷方式' {[void](Assert-PlainPath $item.item);Remove-Item -LiteralPath $item.item -Force -ErrorAction Stop}
        }
    }
}
