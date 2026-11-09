'use strict';
const { psQuote } = require('./windows');

// A detached helper survives Electron and waits for NSIS before relaunching the new app.
function updateScript({ pid, installer, executable, errorFile }) {
  if (!Number.isInteger(pid) || pid < 1) throw new Error('无效的客户端进程号');
  return `$ErrorActionPreference='Stop'; try {
    $oldProcess=Get-Process -Id ${pid} -ErrorAction SilentlyContinue;
    if($oldProcess){ if(-not $oldProcess.WaitForExit(120000)){ throw '等待 RPA Runtime 退出超时' } }
    $setup=Start-Process -FilePath ${psQuote(installer)} -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru;
    if($setup.ExitCode -ne 0){ throw ('安装程序退出码：'+$setup.ExitCode) }
    Start-Process -FilePath ${psQuote(executable)} -WindowStyle Hidden;
  } catch {
    $_.Exception.Message | Set-Content -LiteralPath ${psQuote(errorFile)} -Encoding UTF8;
    if(Test-Path -LiteralPath ${psQuote(executable)}){ Start-Process -FilePath ${psQuote(executable)} -WindowStyle Hidden }
    exit 1;
  }`;
}
module.exports = { updateScript };
