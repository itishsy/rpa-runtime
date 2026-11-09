'use strict';
// Explicit real-machine verification entry point. Not part of npm test or the build scripts.
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs/promises');
const { CaManager } = require('../src/ca-manager');
const { CaWindows } = require('../src/ca-windows');
async function listening(port) { return new Promise(resolve => { const socket = net.connect(port, '127.0.0.1'); socket.setTimeout(1500); const done = value => { socket.destroy(); resolve(value); }; socket.once('connect', () => done(true)); socket.once('error', () => done(false)); socket.once('timeout', () => done(false)); }); }
async function main() {
  if (process.platform !== 'win32') throw Error('仅支持Windows');
  if (await listening(9090)) throw Error('执行器端口仍在运行，请先停止机器人');
  const adapter = new CaWindows();
  const boot = () => adapter.powershell('(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString("o")');
  const beforeBoot = await boot();
  const beforeExplorer = await adapter.powershell('(@(Get-Process explorer -ErrorAction SilentlyContinue)|ForEach-Object {$_.Id}) -join ","');
  const manager = await new CaManager({ userData: path.join(process.env.APPDATA, 'rpa-runtime'), adapter, log: message => console.log(message) }).init();
  const result = await manager.operate('dongguan-gjj-rpa', 'install', progress => console.log(progress.stage + ' ' + progress.component));
  const record = manager.records.find(r => r.id === 'dongguan-gjj-rpa');
  const report = { result, components: await manager.inspect(record), beforeBoot, afterBoot: await boot(), beforeExplorer, afterExplorer: await adapter.powershell('(@(Get-Process explorer -ErrorAction SilentlyContinue)|ForEach-Object {$_.Id}) -join ","'), monitorRunning: await adapter.powershell('@(Get-Process SZCAMonitor -ErrorAction SilentlyContinue).Count') };
  await fs.writeFile(path.join(__dirname, '../artifacts/dongguan-compat-install-result.json'), JSON.stringify(report, null, 2));
  if (report.beforeBoot !== report.afterBoot || report.monitorRunning !== '0' || report.components.some(item => !item.installed)) throw Error('兼容模式验证未通过，请查看结果记录');
  console.log(JSON.stringify(report));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
