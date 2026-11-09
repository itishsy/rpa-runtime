$ProgressPreference='SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
$form=[Windows.Forms.Form]::new()
$form.Text='RPA CA Test Wizard';$form.Width=540;$form.Height=280
$form.StartPosition='CenterScreen';$form.TopMost=$false
function Show-Completion {
 $form.Controls.Clear()
 $now=[Windows.Forms.RadioButton]::new();$now.FlatStyle=[Windows.Forms.FlatStyle]::System;$now.Text='__NOW__';$now.Checked=$true;$now.AutoSize=$true;$now.Location=[Drawing.Point]::new(20,30)
 $later=[Windows.Forms.RadioButton]::new();$later.FlatStyle=[Windows.Forms.FlatStyle]::System;$later.Text='__LATER__';$later.AutoSize=$true;$later.Location=[Drawing.Point]::new(20,70)
 $finish=[Windows.Forms.Button]::new();$finish.Text='__FINISH__';$finish.Location=[Drawing.Point]::new(360,170)
 $form.Controls.AddRange(@($now,$later,$finish));$form.Tag=@{now=$now;later=$later}
 $finish.Add_Click({@{restartNow=$form.Tag.now.Checked;restartLater=$form.Tag.later.Checked}|ConvertTo-Json -Compress|Set-Content -LiteralPath '__RESULT__' -Encoding UTF8;$form.Close()})
}
function Show-Install {
 $form.Controls.Clear()
 $install=[Windows.Forms.Button]::new();$install.Text='安装(&I)';$install.Location=[Drawing.Point]::new(360,170)
 $form.Controls.Add($install);$install.Add_Click({Show-Completion})
}
function Show-License {
 $form.Controls.Clear()
 $accept=[Windows.Forms.RadioButton]::new();$accept.FlatStyle=[Windows.Forms.FlatStyle]::System;$accept.Text='我接受“许可证协议”中的条款(&A)';$accept.AutoSize=$true;$accept.Location=[Drawing.Point]::new(20,30)
 $reject=[Windows.Forms.RadioButton]::new();$reject.FlatStyle=[Windows.Forms.FlatStyle]::System;$reject.Text='我不接受“许可证协议”中的条款';$reject.Checked=$true;$reject.AutoSize=$true;$reject.Location=[Drawing.Point]::new(20,70)
 $next=[Windows.Forms.Button]::new();$next.Text='下一步(&N) >';$next.Enabled=$false;$next.Location=[Drawing.Point]::new(360,170)
 $form.Controls.AddRange(@($accept,$reject,$next));$form.Tag=@{accept=$accept;next=$next}
 $accept.Add_CheckedChanged({$form.Tag.next.Enabled=$form.Tag.accept.Checked})
 $next.Add_Click({Show-Install})
}
$welcome=[Windows.Forms.Label]::new();$welcome.Text='__WELCOME__';$welcome.Location=[Drawing.Point]::new(20,20);$welcome.Size=[Drawing.Size]::new(470,100);$form.Controls.Add($welcome)
$next=[Windows.Forms.Button]::new();$next.Text='__FIRST__';$next.Location=[Drawing.Point]::new(360,170);$form.Controls.Add($next)
$next.Add_Click({if('__SCENARIO__' -eq 'qingdao'){Show-License}else{Show-Completion}})
[void]$form.ShowDialog()
