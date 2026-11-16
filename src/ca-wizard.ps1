# Policy operates on a snapshot of controls; native execution always rechecks process ownership.
function Normalize-CaLabel([string]$text) {
    if(!$text){return ''}
    $normalized=$text.Normalize([Text.NormalizationForm]::FormKC)
    return (($normalized -replace '[\u200B-\u200F\uFEFF]','' -replace '&','' -replace '\(\s*[A-Za-z]\s*\)','' -replace '[<>…]','').Trim()).ToLowerInvariant()
}
function Test-CaRestart([string]$text) { return $text -match '(重启|重新启动|restart|reboot)' }
function Test-CaLater([string]$text) { return $text -match '(稍后|以后|暂不|不|无需).{0,12}(重启|重新启动)|(restart|reboot).{0,25}(later|not now)|(?:do not|don.t|no|without).{0,20}(restart|reboot)' }
function Test-CaRestartDecision($controls) {
    $text=($controls|ForEach-Object {$_.name}) -join ' '
    if(!(Test-CaRestart $text)){return $false}
    # NSIS welcome text says "不需要重新启动你的计算机". This is advice, not a restart request.
    $rebootControls=@($controls|Where-Object {$_.type -in @('Button','CheckBox','RadioButton') -and (Test-CaRestart $_.name)})
    if($rebootControls.Count){return $true}
    $effectiveText=$text -replace '(不需要|无需|不必|不需)\s*(重新启动|重启)',''
    $effectiveText=$effectiveText -replace '(?i)(no (restart|reboot) (is )?(required|necessary)|without (restarting|rebooting)|not (need|require) (to )?(restart|reboot))',''
    if(!(Test-CaRestart $effectiveText)){return $false}
    $question=$effectiveText -match '(必须|需要).{0,10}(重新启动|重启)|(现在|立即|是否|要不要).{0,20}(重新启动|重启)|(重新启动|重启).{0,12}(吗|？|\?)|(?i)(restart|reboot).{0,16}(now|\?)'
    $nextReboots=$effectiveText -match '(单击|点击|按|(?i:click|press)).{0,20}(下一步|(?i:next)).{0,20}(重新启动|重启|(?i:restart|reboot))|(下一步|(?i:next)).{0,12}(将|(?i:will)).{0,12}(重新启动|重启|(?i:restart|reboot))'
    $confirmation=@($controls|Where-Object {$_.type -eq 'Button' -and (Normalize-CaLabel $_.name) -in @('完成','finish','关闭','close','确定','确认','ok','是','yes','否','no')})
    return $question -or $nextReboots -or $confirmation.Count -gt 0
}
function Get-CaWizardAction($controls, [string]$operation, $wizardProfile) {
    $visible=@($controls|Where-Object {$_.enabled -and !$_.offscreen})
    $text=($visible|ForEach-Object {$_.name}) -join ' '
    if($text -match '(安装失败|卸载失败|发生错误|安装出错|installation failed|uninstall failed|fatal error)') { return @{kind='pause'; reason='向导报告失败，需人工检查'} }
    if($text -match 'SDCASecurityClient\.dll' -and $text -match '被占用|正在使用'){return @{kind='pause';reason='青岛CA文件被浏览器等程序占用，请先关闭使用CA的浏览器，再完成向导或重试安装'}}
    if($operation -eq 'uninstall' -and $text -match '(共享文件|共用文件|shared file)' -and $text -match '(删除|移除|remove|delete)') {
        $keep=@($visible|Where-Object {$_.type -eq 'Button' -and (Normalize-CaLabel $_.name) -in @('否','no','保留','keep')})
        if($keep.Count -eq 1){return @{kind='invoke';id=$keep[0].id}}
        return @{kind='pause';reason='共享文件删除提示无法安全确认，已暂停'}
    }
    $restartPage=Test-CaRestartDecision $visible
    # Select the explicit "later" radio first, then verify all "restart now" controls are off.
    $later=@($visible|Where-Object {($_.type -in @('RadioButton','CheckBox','Button')) -and (Test-CaLater $_.name)})
    if($later.Count -gt 1){return @{kind='pause';reason='稍后重启选项不唯一'}}
    if($later.Count -eq 1) {
        $option=$later[0]
        if($option.type -eq 'Button'){return @{kind='invoke';id=$option.id;restartDeferred=$true}}
        if(!$option.selected){return @{kind= $(if($option.type -eq 'RadioButton'){'select'}else{'toggleOn'});id=$option.id;restartDeferred=$true}}
    }
    foreach($control in $visible) {
        if($control.type -notin @('CheckBox','RadioButton') -or !(Test-CaRestart $control.name) -or (Test-CaLater $control.name)){continue}
        if($control.type -eq 'CheckBox' -and $control.selected){return @{kind='toggleOff';id=$control.id;restartDeferred=$true}}
        if($control.type -eq 'RadioButton' -and $control.selected){return @{kind='pause';reason='无法取消立即重启，已停止自动确认'}}
    }
    $buttons=@($visible|Where-Object {$_.type -eq 'Button' -and !($restartPage -and (Normalize-CaLabel $_.name) -in @('是','yes'))})
    # NSIS keeps the progress bar on its completed uninstall page and enables Close.
    # A visible progress bar alone does not mean work is still in progress.
    if(@($controls|Where-Object {$_.type -eq 'ProgressBar' -and !$_.offscreen}).Count -gt 0 -and !@($buttons|Where-Object {(Normalize-CaLabel $_.name) -in @('完成','finish','关闭','close','安装','install','卸载','uninstall','下一步','next','确定','确认','ok')}).Count){return @{kind='wait'}}
    if($restartPage) {
        $no=@($buttons|Where-Object {(Normalize-CaLabel $_.name) -in @('否','no','稍后','以后','稍后重启','restart later','later')})
        if($no.Count -eq 1){return @{kind='invoke';id=$no[0].id;restartDeferred=$true}}
        if(!$later.Count -and !@($visible|Where-Object {$_.type -eq 'CheckBox' -and (Test-CaRestart $_.name) -and !$_.selected}).Count){return @{kind='pause';reason='重启提示无法安全确认，请手动选择稍后重启'}}
    }
    if($operation -eq 'install' -and $wizardProfile.confirmSzcaPrerequisites -and !$restartPage -and
        $text -match '请在安装前主动关掉[\s\S]*避免控件注册失败[\s\S]*您是否继续安装') {
        $yes=@($buttons|Where-Object {(Normalize-CaLabel $_.name) -in @('是','yes')})
        $no=@($buttons|Where-Object {(Normalize-CaLabel $_.name) -in @('否','no')})
        if($buttons.Count -eq 2 -and $yes.Count -eq 1 -and $no.Count -eq 1){return @{kind='invoke';id=$yes[0].id}}
        return @{kind='pause';reason='深圳CA安装确认按钮无法识别'}
    }
    $agreements=@($visible|Where-Object { $_.type -in @('CheckBox','RadioButton') -and $_.name -match '^(我接受|我同意|接受许可|同意许可|i accept|i agree)' -and !$_.selected })
    if($agreements.Count -gt 1){return @{kind='pause';reason='许可确认选项不唯一'}}
    if($agreements.Count -eq 1){$agree=$agreements[0];return @{kind=$(if($agree.type -eq 'RadioButton'){'select'}else{'toggleOn'});id=$agree.id}}
    $allowed=if($operation -eq 'uninstall'){@('卸载','移除','uninstall','remove','下一步','next','确定','确认','ok','是','yes','完成','finish','关闭','close')}else{@('下一步','next','我接受','我同意','i accept','i agree','同意','agree','安装','install','确定','确认','ok','完成','finish','关闭','close')}
    foreach($label in $allowed) {
        $matchingButtons=@($buttons|Where-Object {(Normalize-CaLabel $_.name) -eq $label -and !(Test-CaRestart $_.name)})
        if($matchingButtons.Count -gt 1){return @{kind='pause';reason='同名按钮不唯一，已停止自动确认'}}
        if($matchingButtons.Count -eq 1){return @{kind='invoke';id=$matchingButtons[0].id;restartDeferred=$restartPage}}
    }
    return @{kind='wait'}
}
function Test-CaUninstallConfirmation($controls, [string]$operation) {
    if($operation -ne 'uninstall'){return $false}
    $visible=@($controls|Where-Object {$_.enabled -and !$_.offscreen})
    $text=($visible|Where-Object {$_.type -eq 'Text'}|ForEach-Object {$_.name}) -join ' '
    if((Test-CaRestart $text) -or $text -match '(未能|失败|错误|failed|error|cannot)'){return $false}
    if($text -notmatch '(已(?:经)?(?:成功)?(?:卸载|移除)|卸载(?:已)?(?:经)?(?:完成|成功)|(?i:already (?:been )?uninstalled|successfully (?:uninstalled|removed)|uninstall(?:ation)? (?:was |has been )?(?:completed|successful)))'){return $false}
    $buttons=@($visible|Where-Object {$_.type -eq 'Button'})
    return $buttons.Count -eq 1 -and (Normalize-CaLabel $buttons[0].name) -in @('确定','确认','ok','关闭','close')
}
function Get-CaWindowSnapshot($window) {
    $items=$window.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
    $controls=@();$elements=@{}
    for($index=0;$index -lt $items.Count;$index++) {
        $element=$items.Item($index);$current=$element.Current
        if($current.ControlType.ProgrammaticName -notmatch '(Button|CheckBox|RadioButton|Text|ProgressBar)$'){continue}
        $kind=$current.ControlType.ProgrammaticName.Split('.')[1];$selected=$false
        if($kind -eq 'RadioButton') {$pattern=$element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern);$selected=$pattern.Current.IsSelected}
        if($kind -eq 'CheckBox') {$pattern=$element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern);$selected=$pattern.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off}
        $id=[string]$index;$elements[$id]=$element
        $controls+=@{id=$id;name=$current.Name;type=$kind;enabled=$current.IsEnabled;offscreen=$current.IsOffscreen;selected=$selected}
    }
    return @{controls=$controls;elements=$elements}
}
function Get-CaLiveSnapshot([IntPtr]$handle) {
    if(![CaNoReboot]::IsWindow($handle) -or ![CaNoReboot]::Owns($handle)){return $null}
    try {
        $native=@([CaNoReboot]::Controls($handle))
        if(@($native|Where-Object {$_.type -eq 'Button'}).Count){return @{controls=$native;nativeMode=$true}}
        $window=[System.Windows.Automation.AutomationElement]::FromHandle($handle)
        if(!$window){return $null}
        $snapshot=Get-CaWindowSnapshot $window
        $snapshot.nativeMode=$false
        return $snapshot
    } catch {
        # Installers destroy temporary windows while their next page is being created.
        $exception=$_.Exception
        while($exception) {
            if($exception -is [System.Windows.Automation.ElementNotAvailableException]){return $null}
            $exception=$exception.InnerException
        }
        if(![CaNoReboot]::IsWindow($handle) -or ![CaNoReboot]::Owns($handle)){return $null}
        throw
    }
}
function Get-GdcaWizardAction([IntPtr]$window, $buttons) {
    $templates=[Collections.Generic.List[int[]]]::new()
    $labels=[Collections.Generic.List[string]]::new()
    foreach($label in @('later','complete','install','accept','loading')) {
        foreach($template in $buttons.$label){$templates.Add([int[]]$template);$labels.Add($label)}
    }
    $matches=[CaGdca.Wizard]::Scan($window,$templates.ToArray())
    if(!$matches){return $null}
    $found=@{}
    for($index=0;$index -lt $matches.Length;$index++){
        $location=$matches[$index]
        if($location -eq -1){continue}
        $label=$labels[$index]
        if($location -eq -2 -or ($found.ContainsKey($label) -and $found[$label].location -ne $location)){return $null}
        $found[$label]=@{label=$label;location=$location;template=$templates[$index]}
    }
    if($found.later){return $found.later}
    if($found.complete){return $found.complete}
    if($found.install -and $found.accept){return $found.accept}
    if($found.install){return $found.install}
    return $found.loading
}
function Invoke-CaWizardLoop($child, $wizardProfile, [string]$operation) {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $deadline=[DateTime]::UtcNow.AddSeconds([int]$wizardProfile.timeoutSeconds)
    $unknownSince=$null;$quietSince=$null;$lastSignature='';$lastActionAt=[DateTime]::MinValue;$clickCount=0;$deferred=$false;$lastStep=''
    while([DateTime]::UtcNow -lt $deadline) {
        $members=@([CaNoReboot]::ProcessIds()|Where-Object {$_ -ne $PID})
        $owned=@()
        foreach($handle in [CaNoReboot]::OwnedWindows()) {
            if([CaNoReboot]::ClassName($handle) -in @('ConsoleWindowClass','IME','MSCTFIME UI','WanNengWBStatus','tooltips_class32','gdipButton')){continue}
            $windowProcess=[CaNoReboot]::WindowProcessId($handle)
            if($members -contains $windowProcess){$process=Get-Process -Id $windowProcess -ErrorAction SilentlyContinue;if($process -and $wizardProfile.ignoreProcessNames -notcontains ($process.ProcessName+'.exe')){$owned+=,@{handle=$handle}}}
        }
        $acted=$false;$progressing=$false
        foreach($window in $owned) {
            $title=[CaNoReboot]::Title($window.handle)
            $known=@($wizardProfile.windowTitles|Where-Object {$title.IndexOf($_,[StringComparison]::OrdinalIgnoreCase) -ge 0}).Count -gt 0
            $snapshot=Get-CaLiveSnapshot $window.handle
            if(!$snapshot){continue}
            # Some uninstallers use a generic title for the final success acknowledgment.
            # Only an owned, explicit success message with a single safe button qualifies.
            $gdcaWindow=$operation -eq 'install' -and $wizardProfile.gdcaWizard -and
                [CaNoReboot]::ClassName($window.handle) -eq 'TWizardForm' -and ($known -or !$title)
            if(!$known -and !$gdcaWindow -and !(Test-CaUninstallConfirmation $snapshot.controls $operation)){continue}
            $available=(@($snapshot.controls|Where-Object {$_.type -eq 'Button' -and $_.enabled -and !$_.offscreen}|Select-Object -First 8|ForEach-Object {$_.name}) -join '、')
            $lastStep='；窗口：'+$title+'；可用按钮：'+$available
            $nativeMode=$snapshot.nativeMode
            $decision=Get-CaWizardAction $snapshot.controls $operation $wizardProfile
            if($decision.kind -eq 'pause'){
                $available=(@($snapshot.controls|Where-Object {$_.type -eq 'Button' -and $_.enabled -and !$_.offscreen}|Select-Object -First 8|ForEach-Object {$_.name}) -join '、')
                throw ($decision.reason+'；窗口：'+$title+'；按钮：'+$available)
            }
            $gdca=$null
            if($decision.kind -eq 'wait'){
                if($gdcaWindow) {
                    $gdca=Get-GdcaWizardAction $window.handle $gdcaButtons
                }
                if(!$gdca -or $gdca.label -eq 'loading'){
                    if($gdca.label -eq 'loading' -or @($snapshot.controls|Where-Object {$_.type -eq 'ProgressBar' -and !$_.offscreen}).Count -gt 0){$progressing=$true}
                    continue
                }
                $decision=@{kind='image';id=$gdca.label;restartDeferred=($gdca.label -eq 'later')}
            }
            $signature=$title+'|'+(($snapshot.controls|ForEach-Object {$_.name+':'+$_.selected}) -join '|')+'|'+$decision.id+'|'+$decision.kind
            if($signature -eq $lastSignature -and ([DateTime]::UtcNow-$lastActionAt).TotalSeconds -lt 3){continue}
            # Never act on a recycled control belonging to another process.
            if($gdca) {
                if(![CaGdca.Wizard]::Click($window.handle,$gdca.template,$gdca.location)){continue}
            } elseif($nativeMode) {
                $controlHandle=[IntPtr]::new([long]$decision.id)
                if($decision.kind -eq 'invoke'){[CaNoReboot]::Click($controlHandle)}else {
                    [CaNoReboot]::Click($controlHandle)
                    Start-Sleep -Milliseconds 300
                    $desired=$decision.kind -ne 'toggleOff'
                    if([CaNoReboot]::Checked($controlHandle) -ne $desired){throw '无法安全设置向导选项，已停止自动确认'}
                }
            } else {
                $element=$snapshot.elements[[string]$decision.id]
                if(!(@([CaNoReboot]::ProcessIds()) -contains $element.Current.ProcessId)){throw '安装向导进程已变化，请重新检测'}
                if(!$element.Current.IsEnabled -or $element.Current.IsOffscreen){continue}
                switch($decision.kind) {
                    'invoke' { $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
                    'select' { $element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() }
                    'toggleOn' { $pattern=$element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern);if($pattern.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::On){$pattern.Toggle()};if($pattern.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::On){throw '无法确认向导选项'} }
                    'toggleOff' { $pattern=$element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern);if($pattern.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off){$pattern.Toggle()};if($pattern.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off){throw '无法取消立即重启选项'} }
                }
            }
            $deferred=$deferred -or [bool]$decision.restartDeferred;$lastSignature=$signature;$lastActionAt=[DateTime]::UtcNow;$clickCount++;$acted=$true
            if($clickCount -gt 100){throw '向导步骤过多，已停止自动确认'}
            break
        }
        if($acted){$unknownSince=$null;Start-Sleep -Milliseconds 400;continue}
        if($progressing){$unknownSince=$null;Start-Sleep -Milliseconds 300;continue}
        if($owned.Count -gt 0) {
            $quietSince=$null
            if(!$unknownSince){$unknownSince=[DateTime]::UtcNow}
            if(([DateTime]::UtcNow-$unknownSince).TotalSeconds -gt 60){throw ('出现未适配或无响应的向导步骤，请人工处理后刷新状态'+$lastStep)}
        } elseif($child.HasExited) {
            if(!$quietSince){$quietSince=[DateTime]::UtcNow}
            if(([DateTime]::UtcNow-$quietSince).TotalSeconds -gt 3){return @{code=[int]$child.ExitCode;wizardClicks=$clickCount;restartDeferred=$deferred;rebootBlocked=[CaNoReboot]::ExitWindowsBlocked()}}
        }
        Start-Sleep -Milliseconds 300
    }
    throw ('向导等待超时；已保留当前窗口，请人工处理后刷新状态'+$lastStep)
}
