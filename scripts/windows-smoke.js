'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { Windows } = require('../src/windows');
const { updateScript } = require('../src/self-update');

async function main() {
  if (process.platform !== 'win32') throw new Error('此验证仅支持 Windows');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpa-launch-'));
  const windows = new Windows({ settings: { workPath: root, runAsAdmin: false } });
  let helperPid;
  try {
    await fs.writeFile(path.join(root, 'startup.bat'), '@echo off\r\necho ready>started.txt\r\nping -n 30 127.0.0.1 >nul\r\n');
    await windows.start();
    for (let attempt = 0; attempt < 20; attempt++) {
      try { await fs.access(path.join(root, 'started.txt')); break; } catch { await new Promise(resolve => setTimeout(resolve, 200)); }
    }
    assert.match(await fs.readFile(path.join(root, 'started.txt'), 'utf8'), /ready/);
    const inventory = await windows.inventory();
    helperPid = inventory.find(item => item.ParentProcessId === windows.launchPid && /^ping\.exe$/i.test(item.Name))?.ProcessId;
    assert.ok(helperPid, '测试批处理的子进程应在运行');
    const running = windows.executorProcesses(inventory);
    assert.ok(running.some(item => item.ProcessId === windows.launchPid));
    const ids = new Set(running.map(item => item.ProcessId));
    await windows.stop();
    const remaining = await windows.inventory();
    assert.ok(!remaining.some(item => ids.has(item.ProcessId)));
    assert.ok(remaining.some(item => item.ProcessId === helperPid), '停止执行器应保留非执行器子进程');
    const script = updateScript({ pid: 123, installer: path.join(root, "test's setup.exe"), executable: path.join(root, 'app.exe'), errorFile: path.join(root, 'error.log') });
    const encoded = Buffer.from(script, 'utf8').toString('base64');
    await windows.powershell(`$source=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')); $tokens=$null; $errors=$null; [void][System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors); if($errors.Count){ throw ($errors | Out-String) }`);
    console.log('Windows 进程验证通过：隐藏启动批处理、定向停止执行器、自身更新脚本解析。');
  } finally {
    if (windows.launchPid) await windows.stop().catch(() => {});
    if (helperPid) await windows.kill([helperPid]);
    const absolute = path.resolve(root);
    if (!absolute.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('临时目录校验失败');
    await fs.rm(absolute, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
