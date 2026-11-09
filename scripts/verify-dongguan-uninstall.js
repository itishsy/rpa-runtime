'use strict';
// Real-machine uninstall, explicitly opt-in; never included in automated tests.
const path = require('node:path');
const fs = require('node:fs/promises');
const net = require('node:net');
const { CaWindows } = require('../src/ca-windows');
const { CaManager } = require('../src/ca-manager');
async function main() {
  if (!process.argv.includes('--run') || process.platform !== 'win32') throw Error('实机卸载需Windows及显式--run');
  const running = await new Promise(resolve => { const s = net.connect(9090, '127.0.0.1'); s.setTimeout(1500); const done = value => { s.destroy(); resolve(value); }; s.once('connect', () => done(true)); s.once('error', () => done(false)); s.once('timeout', () => done(false)); });
  if (running) throw Error('请先停止机器人');
  const adapter = new CaWindows();
  const machine = async () => ({ boot: await adapter.powershell('(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString("o")'), explorer: await adapter.powershell('(@(Get-Process explorer -ErrorAction SilentlyContinue)|ForEach-Object {$_.Id}) -join ","') });
  const before = await machine();
  const manager = await new CaManager({ userData: path.join(__dirname, '../artifacts/dongguan-uninstall-check'), adapter, log: console.log }).init();
  let result, error;
  try { result = await manager.operate('dongguan-gjj-rpa', 'uninstall', p => console.log(p.component)); } catch (e) { error = e.message; }
  const reports = await adapter.verifyRemoved(manager.records.find(r => r.id === 'dongguan-gjj-rpa').packages);
  const after = await machine();
  const report = { before, after, result, error, reports };
  await fs.writeFile(path.join(__dirname, '../artifacts/dongguan-uninstall-result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  if (error || before.boot !== after.boot || before.explorer !== after.explorer || reports.some(r => r.residue || r.installed)) process.exitCode = 1;
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
