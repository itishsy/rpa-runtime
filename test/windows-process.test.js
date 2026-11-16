'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Windows } = require('../src/windows');

test('停止进程容忍已退出及停止瞬间退出，权限失败仍向上传递', { skip: process.platform !== 'win32' }, async () => {
  const windows = new Windows({ settings: { runAsAdmin: false } });
  const run = windows.powershell.bind(windows);
  // A real child which has already exited reproduces the stale inventory PID.
  const pid = Number(await run("$child=Start-Process powershell.exe -ArgumentList '-NoProfile -Command exit 0' -WindowStyle Hidden -PassThru; $child.WaitForExit(); $child.Id"));
  await windows.kill([pid]);
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 30'], { windowsHide: true, stdio: 'ignore' });
  const ended = once(child, 'exit');
  await once(child, 'spawn');
  try {
    await windows.kill([child.pid]);
    await ended;
    assert.ok(child.exitCode !== null || child.signalCode !== null);
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); }
  let output;
  for (const exited of [true, false]) {
    windows.powershell = async script => { output = await run(`
      function Get-Process { param($Id,$ErrorAction)
        $target=[pscustomobject]@{HasExited=$${exited}}
        $target | Add-Member -MemberType ScriptMethod -Name Dispose -Value { Write-Output 'disposed' }
        $target | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { return $true }
        return $target
      }
      function Stop-Process { param($InputObject,[switch]$Force,$ErrorAction) throw 'simulated access denied' }
      ${script}`); return output; };
    if (exited) { await windows.kill([2412]); assert.match(output, /disposed/); }
    else await assert.rejects(windows.kill([2412]), /simulated access denied/);
  }
});
