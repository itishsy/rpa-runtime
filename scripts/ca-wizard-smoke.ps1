param([switch]$PolicyOnly,[ValidateSet('install','uninstall')][string]$Operation='install',[switch]$Qingdao,[switch]$HaitaiSfx)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$projectRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
. (Join-Path $projectRoot 'src/ca-wizard.ps1')
function Control([string]$id,[string]$name,[string]$type='Button',[bool]$selected=$false) { return @{id=$id;name=$name;type=$type;selected=$selected;enabled=$true;offscreen=$false} }
$cases=@(
 @{name='huizhou-prerequisites';profile=@{confirmSzcaPrerequisites=$true};controls=@((Control text '请在安装前主动关掉 IE浏览器等软件，避免控件注册失败！您是否继续安装 请单击“是”继续，或按“否”退出安装！' Text),(Control y '是(&Y)'),(Control n '否(&N)'));expected='invoke';id='y'},
 @{name='huizhou-prerequisites-other-profile';controls=@((Control text '请在安装前主动关掉 IE浏览器等软件，避免控件注册失败！您是否继续安装' Text),(Control y '是'),(Control n '否'));expected='wait'},
 @{name='haitai-sfx';controls=@((Control text 'Press Install button to start extraction.' Text),(Control progress '' ProgressBar),(Control i 'Install'),(Control cancel 'Cancel'));expected='invoke';id='i'},
 @{name='dongguan-inno-welcome';controls=@((Control text '欢迎使用 深圳CA数字证书驱动 安装向导' Text),(Control n '下一步(N) >'),(Control cancel '取消'));expected='invoke';id='n'},
 @{name='qingdao-welcome';controls=@((Control text '在开始安装之前，建议先关闭其他所有应用程序。这将允许安装程序更新指定的系统文件，而不需要重新启动你的计算机。' Text),(Control n '下一步(&N) >'),(Control cancel '取消'));expected='invoke';id='n'},
 @{name='qingdao-reboot-finish';controls=@((Control text '你的系统需要重新启动，以便完成公积金证书助手的安装。现在要重新启动吗？' Text),(Control now '是，现在重新启动(&Y)' RadioButton $true),(Control later '否，我稍后再自行重新启动(&N)' RadioButton),(Control finish '完成(&F)'));expected='select';id='later'},
 @{name='next-reboots';controls=@((Control text '点击下一步将重新启动计算机' Text),(Control next '下一步(&N) >'));expected='pause'},
 @{name='restart-required-next';controls=@((Control text '必须重新启动计算机，请点击下一步' Text),(Control next '下一步(&N) >'));expected='pause'},
 @{name='qingdao-dll-busy';controls=@((Control text '安装程序检测到 SDCASecurityClient.dll 被占用。请确认您的浏览器已关闭，点击确定继续安装。' Text),(Control ok '确定'));expected='pause'},
 @{name='install-fullwidth';controls=@((Control i '安装（I）'));expected='invoke';id='i'},
 @{name='install-fullwidth-hotkey';controls=@((Control i '安装（＆Ｉ）'));expected='invoke';id='i'},
 @{name='install-spaced-hotkey';controls=@((Control i '安装( I )'));expected='invoke';id='i'},
 @{name='finish-fullwidth';controls=@((Control f '完成（F）'));expected='invoke';id='f'},
 @{name='reboot-button-fullwidth';controls=@((Control r '安装并立即重启（I）'));expected='pause'},
 @{name='next';controls=@((Control n '下一步(&N) >'));expected='invoke';id='n'},
 @{name='install';controls=@((Control i '安装'));expected='invoke';id='i'},
 @{name='uninstall';operation='uninstall';controls=@((Control u '卸载'));expected='invoke';id='u'},
 @{name='uninstall-yes';operation='uninstall';controls=@((Control y '是'));expected='invoke';id='y'},
 @{name='later-radio';controls=@((Control now '立即重启' RadioButton $true),(Control later '稍后重启' RadioButton),(Control finish '完成'));expected='select';id='later'},
 @{name='later-selected';controls=@((Control now '立即重启' RadioButton),(Control later '稍后重启' RadioButton $true),(Control finish '完成'));expected='invoke';id='finish'},
 @{name='restart-checkbox';controls=@((Control restart '安装完成后重启计算机' CheckBox $true),(Control finish 'Finish'));expected='toggleOff';id='restart'},
 @{name='restart-checkbox-off';controls=@((Control restart '安装完成后重启计算机' CheckBox),(Control finish 'Finish'));expected='invoke';id='finish'},
 @{name='restart-no';operation='uninstall';controls=@((Control text '是否重新启动计算机？' Text),(Control y '是'),(Control n '否'));expected='invoke';id='n'},
 @{name='restart-only-yes';operation='uninstall';controls=@((Control text '是否重新启动计算机？' Text),(Control y '是'));expected='pause'},
 @{name='restart-unknown';controls=@((Control text 'Restart required' Text),(Control ok 'OK'));expected='pause'},
 @{name='restart-now-alone';controls=@((Control now '立即重启'));expected='pause'},
 @{name='english-later';controls=@((Control now 'Restart now' RadioButton $true),(Control later 'Restart later' RadioButton),(Control finish 'Finish'));expected='select';id='later'},
 @{name='agreement';controls=@((Control a '我接受许可协议' CheckBox),(Control n 'Next'));expected='toggleOn';id='a'},
 @{name='ambiguous';controls=@((Control a '下一步'),(Control b '下一步'));expected='pause'},
 @{name='error';controls=@((Control text '安装失败' Text),(Control ok '确定'));expected='pause'},
 @{name='progress';controls=@((Control progress 'Installing' ProgressBar),(Control text '安装完成后需要重启' Text));expected='wait'},
 @{name='uninstall-complete-close-cn';operation='uninstall';controls=@((Control progress '' ProgressBar),(Control text '卸载已完成。' Text),(Control close '关闭（C）'));expected='invoke';id='close'},
 @{name='uninstall-complete-close-en';operation='uninstall';controls=@((Control progress '' ProgressBar),(Control text 'Uninstall completed.' Text),(Control close 'Close'));expected='invoke';id='close'},
 @{name='uninstall-disabled-close';operation='uninstall';controls=@((Control progress '' ProgressBar),@{id='close';name='关闭(&C)';type='Button';enabled=$false;offscreen=$false});expected='wait'},
 @{name='uninstall-hidden-close';operation='uninstall';controls=@((Control progress '' ProgressBar),@{id='close';name='关闭(&C)';type='Button';enabled=$true;offscreen=$true});expected='wait'},
 @{name='uninstall-close-reboot';operation='uninstall';controls=@((Control progress '' ProgressBar),(Control text '关闭后立即重新启动计算机' Text),(Control close '关闭(&C)'));expected='pause'},
 @{name='uninstall-success-confirm';operation='uninstall';controls=@((Control text '公积金证书助手已经卸载。' Text),(Control confirm '确认'));expected='invoke';id='confirm'},
 @{name='uninstall-success-confirm-progress';operation='uninstall';controls=@((Control progress '' ProgressBar),(Control text '公积金证书助手已经卸载。' Text),(Control confirm '确认（O）'));expected='invoke';id='confirm'},
 @{name='license-button-cn';controls=@((Control text '许可协议' Text),(Control accept '我接受（I）'));expected='invoke';id='accept'},
 @{name='license-button-en';controls=@((Control text 'License agreement' Text),(Control accept 'I Agree'));expected='invoke';id='accept'},
 @{name='shared-file-keep';operation='uninstall';controls=@((Control text '是否删除共享文件？' Text),(Control yes '是（Y）'),(Control no '否（N）'));expected='invoke';id='no'},
 @{name='shared-file-unknown';operation='uninstall';controls=@((Control text 'Delete shared file?' Text),(Control yes 'Yes'));expected='pause'},
 @{name='unknown';controls=@((Control text '需要输入许可证密钥' Text),(Control b '激活'));expected='wait'}
)
$results=@()
foreach($case in $cases) {
 $caseOperation=if($case.operation){$case.operation}else{'install'}
 $actual=Get-CaWizardAction $case.controls $caseOperation $case.profile
 if($actual.kind -ne $case.expected -or ($case.id -and $actual.id -ne $case.id)){throw ('Policy failed: '+$case.name+' '+($actual|ConvertTo-Json -Compress))}
 $results+=@{name=$case.name;kind=$actual.kind}
}
$confirmation=@((Control text '公积金证书助手已经卸载。' Text),(Control confirm '确认'))
if(!(Test-CaUninstallConfirmation $confirmation uninstall)){throw 'Generic uninstall success dialog was not recognized'}
if(Test-CaUninstallConfirmation $confirmation install){throw 'Uninstall success fallback applied to install'}
foreach($text in @('尚未卸载','卸载失败','已经卸载但发生错误','已经卸载，是否立即重新启动计算机？','是否卸载公积金证书助手？')) {
 if(Test-CaUninstallConfirmation @((Control text $text Text),(Control confirm '确认')) uninstall){throw ('Unsafe generic dialog accepted: '+$text)}
}
if(Test-CaUninstallConfirmation @((Control text '已经卸载' Text),(Control one '确认'),(Control two '确定')) uninstall){throw 'Ambiguous generic dialog accepted'}
if($PolicyOnly){$results|ConvertTo-Json -Compress;exit 0}
Add-Type -TypeDefinition (Get-Content -LiteralPath (Join-Path $projectRoot 'src/ca-no-reboot.cs') -Raw)
[CaNoReboot]::Initialize()
if(![CaNoReboot]::ExitWindowsBlocked()){throw 'Job restriction missing'}
if([CaNoReboot]::ProcessIds() -notcontains $PID){throw 'Job process ownership missing'}
$artifacts=Join-Path $projectRoot 'artifacts'
[IO.Directory]::CreateDirectory($artifacts)|Out-Null
$resultFile=Join-Path $artifacts 'ca-test-wizard-result.json'
if(Test-Path -LiteralPath $resultFile){Remove-Item -LiteralPath $resultFile}
$mock=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'fixtures/ca-test-wizard.ps1') -Raw -Encoding UTF8
$first=if($Operation -eq 'uninstall'){'Uninstall'}elseif($Qingdao){'下一步(&N) >'}else{'Next'}
$welcomeText=if($Qingdao){'在开始安装之前，建议先关闭其他所有应用程序。这将允许安装程序更新指定的系统文件，而不需要重新启动你的计算机。'}else{'Click Next to continue.'}
$mock=$mock.Replace('__SCENARIO__',$(if($Qingdao){'qingdao'}else{'generic'})).Replace('__RESULT__',$resultFile.Replace("'","''")).Replace('__FIRST__',$first).Replace('__WELCOME__',$welcomeText).Replace('__NOW__',$(if($Qingdao){'是，现在重新启动(&Y)'}else{'Restart now'})).Replace('__LATER__',$(if($Qingdao){'否，我稍后再自行重新启动(&N)'}else{'Restart later'})).Replace('__FINISH__',$(if($Qingdao){'完成(&F)'}else{'Finish'}))
if($HaitaiSfx){
 $mock=$mock.Replace('RPA CA Test Wizard','WinRAR self-extracting archive').Replace('Click Next to continue.','Press Install button to start extraction.').Replace("Text='Next'","Text='Install'")
 $mock=$mock.Replace('[void]$form.ShowDialog()', '$bar=[Windows.Forms.ProgressBar]::new();$bar.Location=[Drawing.Point]::new(20,140);$form.Controls.Add($bar);[void]$form.ShowDialog()')
}
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName='powershell.exe';$start.Arguments='-NoProfile -NonInteractive -OutputFormat Text -STA -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($mock));$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardError=$true;$start.RedirectStandardOutput=$true
$child=[Diagnostics.Process]::Start($start)
try {
 $response=Invoke-CaWizardLoop $child @{windowTitles=$(if($HaitaiSfx){@('WinRAR self-extracting archive')}else{@('RPA CA Test Wizard')});timeoutSeconds=45;ignoreProcessNames=@()} $Operation
 if($response.code -ne 0 -or $response.wizardClicks -lt $(if($Qingdao){6}else{3})){throw ('Mock wizard result invalid: '+($response|ConvertTo-Json -Compress))}
 $result=Get-Content -LiteralPath $resultFile -Raw|ConvertFrom-Json
 if($result.restartNow -or !$result.restartLater){throw 'Did not choose restart later'}
 Write-Output ('CA '+$Operation+' 向导验证通过：'+$cases.Count+'个策略场景、真实控件下一步/稍后重启/完成、Job限制；未调用任何系统重启接口')
} finally {if(!$child.HasExited){$child.Kill()};Write-Output $child.StandardError.ReadToEnd();Write-Output $child.StandardOutput.ReadToEnd();$child.Dispose()}
