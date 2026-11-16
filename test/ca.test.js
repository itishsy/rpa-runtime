'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const AdmZip = require('adm-zip');
const { fixture } = require('./helpers');
const { CaManager, validateCatalog, validateDir, validateRegistry, downloadAnonymous } = require('../src/ca-manager');
const { RuntimeApp } = require('../src/runtime-app');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const payload = Buffer.from('test-only installer; never execute');
const retiredRecord = id => structuredClone(require('./fixtures/retired-dongguan.json').find(r => r.id === id));
function pack(id = 'one', extra = {}) { return { id, name: id, type: 'exe', url: 'https://ca.example.com/' + id + '.exe', sha256: hash(payload), automatic: true, installArgs: ['/S'], uninstallArgs: ['/S'], detectFile: `%APPDATA%\\Vendor-${id}\\uninst.exe`, uninstallFile: `%APPDATA%\\Vendor-${id}\\uninst.exe`, cleanupDirs: [`%APPDATA%\\Vendor-${id}`], cleanupRegistry: [], ...extra }; }
function catalog(packages = [pack()]) { return [{ id: 'region-ca', region: '测试地区', system: '社保与公积金', name: '测试CA', packages }]; }
async function setup(t, packages) {
  const { userData } = await fixture(t); const calls = [], states = new Map();
  const adapter = {
    async inspect(p) { return states.get(p.id) || { installed: false, residue: false }; },
    async execute(p, action) { calls.push(action + ':' + p.id); states.set(p.id, { installed: action === 'install', residue: true }); return { code: 0 }; },
    async cleanup(p) { calls.push('clean:' + p.id); states.set(p.id, { installed: false, residue: false }); },
    async verifyRemoved(packages) { return packages.map(p => ({ id: p.id, name: p.name, verified: true, installed: false, residue: false, remaining: [], ...(states.get(p.id) || {}) })); }
  };
  const manager = await new CaManager({ userData, adapter, download: async (_url, target) => fs.writeFile(target, payload) }).init();
  await manager.save(catalog(packages)); return { manager, adapter, calls, states, userData };
}
test('CA清单验证：目录边界、系统证书保护、重复目录、产品GUID及ZIP路径', () => {
  for (const value of ['%APPDATA%', '%APPDATA%\\..\\Windows', '%APPDATA%\\Microsoft\\Crypto', '%PROGRAMFILES%\\Common Files', 'C:\\Windows', '%APPDATA%\\Vendor\\..', '%APPDATA%\\Vendor\\*', '%APPDATA%\\Microsoft.', '%APPDATA%\\MICROS~1', '%APPDATA%\\Vendor\\.. ']) assert.throws(() => validateDir(value));
  for (const value of ['HKLM:\\Software', 'HKCU:\\Software\\Microsoft', 'HKLM:\\System', 'HKCU:\\Software\\Classes\\Test']) assert.throws(() => validateRegistry(value));
  assert.throws(() => validateCatalog(catalog([pack('one'), pack('two', { cleanupDirs: ['%APPDATA%\\Vendor-one'] })])), /重叠/);
  assert.throws(() => validateCatalog(catalog([pack('one', { type: 'msi', productCode: 'bad' })])), /GUID/);
  assert.throws(() => validateCatalog(catalog([pack('one', { archiveEntry: '../evil.exe', installerSha256: hash(payload) })])), /ZIP/);
  assert.throws(() => validateCatalog(catalog([pack('one', { uninstallFile: '%APPDATA%\\Other\\uninst.exe' })])), /专用目录/);
});
test('惠州公积金安装暂停，保留卸载入口和固定安装包校验', async t => {
  const { caSafetyReason, vendorProfile } = require('../src/ca-safety');
  const { userData } = await fixture(t);
  const manager = await new CaManager({ userData }).init();
  const row = manager.list().find(item => item.id === 'huizhou-gjj');
  const [p] = row.packages;
  assert.equal(row.automationMode, 'blocked');
  assert.equal(row.safetyBlock, '');
  assert.match(row.installBlock, /蓝屏/);
  assert.ok(vendorProfile(p).detectSha256);
  assert.deepEqual(p.installArgs, ['/LANG=chs', '/SP-', '/NORESTART', '/RESTARTEXITCODE=3010']);
  assert.ok(p.uninstallArgs.includes('/VERYSILENT'));
  assert.equal(p.wizard.enabled, true);
  assert.throws(() => validateCatalog(catalog([{ ...p, wizard: null }])), /HTTPS/);
  assert.ok(caSafetyReason({ ...p, installArgs: ['/S'] }));
  await assert.rejects(manager.operate(row.id, 'install'), /蓝屏/);
  await assert.rejects(manager.prepare(p), /蓝屏/);
  await assert.rejects(manager.prepare({ ...p, id: 'renamed', sha256: p.sha256.toUpperCase() }), /蓝屏/);
  await assert.rejects(manager.adapter.execute(p, 'install'), /蓝屏/);
  manager.adapter.admin = async () => ({ code: 0 });
  assert.deepEqual(await manager.adapter.execute(p, 'uninstall'), { code: 0 });

  const target = path.join(userData, 'huizhou.exe');
  let requests = 0;
  const fetchImpl = async (url, options) => {
    requests++;
    assert.equal(url, p.url);
    assert.equal(options.credentials, 'omit');
    return new Response(null, { status: 302, headers: { location: 'http://other.example/driver.exe' } });
  };
  await assert.rejects(downloadAnonymous(p.url, target, { sha256: p.sha256, fetchImpl }), /HTTPS/);
  assert.equal(requests, 1);
  await assert.rejects(downloadAnonymous(p.url, target, { sha256: hash(payload), fetchImpl }), /HTTPS/);
  assert.equal(requests, 1);
});
test('CA多个组件：全部下载校验后顺序安装，重入跳过已安装，反向卸载并验证清理', async t => {
  const { manager, calls } = await setup(t, [pack('one'), pack('two')]);
  await manager.operate('region-ca', 'install');
  assert.deepEqual(calls, ['install:one', 'install:two']); assert.equal(manager.list()[0].status, '已安装');
  await manager.operate('region-ca', 'install'); assert.equal(calls.length, 2);
  await manager.operate('region-ca', 'uninstall');
  assert.deepEqual(calls.slice(2), ['uninstall:two', 'clean:two', 'uninstall:one', 'clean:one']);
  assert.equal(manager.list()[0].status, '未安装'); assert.match(manager.list()[0].detail, /验证/);
});
test('任一安装包校验失败时，全部组件均不执行；失败状态可展示', async t => {
  const { manager, calls } = await setup(t, [pack('one'), pack('two', { sha256: '0'.repeat(64) })]);
  await assert.rejects(manager.operate('region-ca', 'install'), /校验失败/); assert.deepEqual(calls, []);
  assert.equal(manager.list()[0].status, '安装失败');
});
test('ZIP只解压指定安装程序，并验证内层哈希', async t => {
  const { manager } = await setup(t); const zip = new AdmZip(); zip.addFile('CA/setup.exe', payload); zip.addFile('other.txt', Buffer.from('ignore'));
  const bytes = zip.toBuffer(); const p = pack('one', { archiveEntry: 'CA/setup.exe', installerSha256: hash(payload), sha256: hash(bytes) });
  manager.download = async (_url, target) => fs.writeFile(target, bytes);
  const target = await manager.prepare(p, () => {}); assert.deepEqual(await fs.readFile(target), payload);
  await assert.rejects(manager.prepare({ ...p, installerSha256: '0'.repeat(64) }, () => {}), /安装程序校验失败/);
});
test('卸载未成功不得清理；仅残留状态可单独重新清理；残留检查失败不虚报成功', async t => {
  const { manager, adapter, states, calls } = await setup(t); states.set('one', { installed: true, residue: true });
  adapter.execute = async () => ({ code: 0 });
  await assert.rejects(manager.operate('region-ca', 'uninstall'), /仍被检测为已安装/); assert.deepEqual(calls, []);
  states.set('one', { installed: false, residue: true }); await manager.operate('region-ca', 'uninstall'); assert.deepEqual(calls, ['clean:one']);
  states.set('one', { installed: false, residue: true }); adapter.cleanup = async () => {};
  await assert.rejects(manager.operate('region-ca', 'uninstall'), /仍有残留/);
});
test('安装取消和重启结果：1602失败；前一组件需重启不会掩盖后续组件安装失败', async t => {
  const { manager, adapter, states } = await setup(t, [pack('one'), pack('two')]);
  adapter.execute = async () => ({ code: 1602 }); await assert.rejects(manager.operate('region-ca', 'install'), /1602/);
  adapter.execute = async p => ({ code: p.id === 'one' ? 3010 : 0 });
  await assert.rejects(manager.operate('region-ca', 'install'), /two 未通过安装检测/);
  await manager.save(catalog([pack('one')])); await manager.operate('region-ca', 'install'); assert.equal(manager.list()[0].rebootRequired, true);
  states.set('one', { installed: true, residue: true });
  await assert.rejects(manager.operate('region-ca', 'uninstall'), /重启后重试清理/);
});

test('卸载单组件残留不阻断其他组件，汇总复查仍保存失败明细', async t => {
  const { manager, adapter, states, calls, userData } = await setup(t, [pack('one'), pack('two')]);
  states.set('one', { installed: true, residue: true });
  states.set('two', { installed: true, residue: true });
  const cleanup = adapter.cleanup;
  adapter.cleanup = async p => { if (p.id === 'two') throw Error('共享文件仍存在'); await cleanup(p); };
  await assert.rejects(manager.operate('region-ca', 'uninstall'), /共享文件仍存在/);
  assert.deepEqual(calls, ['uninstall:two', 'uninstall:one', 'clean:one']);
  assert.equal(states.get('one').residue, false);
  const report = JSON.parse(await fs.readFile(path.join(userData, 'ca-uninstall-last.json'), 'utf8'));
  assert.equal(report.reports[1].residue, true);
  assert.equal(manager.list()[0].status, '卸载失败');
});

test('NETCA空目录可移除，共享目录中其他产品文件保留', { skip: process.platform !== 'win32' }, async () => {
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '../scripts/ca-empty-cleanup-smoke.ps1')], { windowsHide: true, timeout: 15000 });
  assert.match(result.stdout, /ok/);
});

test('卸载向导异常时不启动下一组件，防止多个向导并行', async t => {
  const { manager, adapter, states, calls } = await setup(t, [pack('one'), pack('two')]);
  states.set('one', { installed: true, residue: true }); states.set('two', { installed: true, residue: true });
  adapter.execute = async p => { calls.push('execute:' + p.id); throw Error('未知向导步骤'); };
  await assert.rejects(manager.operate('region-ca', 'uninstall'), /未知向导步骤/);
  assert.deepEqual(calls, ['execute:two']);
});

test('东莞USBKey整体验证覆盖ESKey及ePass子驱动，清理目录不扩展', { skip: process.platform !== 'win32' }, async () => {
  const { CaWindows } = require('../src/ca-windows');
  const adapter = new CaWindows();
  adapter.powershell = async () => '[]';
  const usb = require('../src/ca-compat-profiles.json')[0];
  const [plan] = await adapter.cleanupPlans([usb]);
  assert.equal(plan.verificationDirs.length, 2);
  assert.ok(plan.verificationDirs.some(dir => dir.endsWith('\\Excelsecu SZCA')));
  assert.ok(plan.verificationDirs.some(dir => dir.endsWith('\\ePass3000GM_SZCA')));
  assert.equal(plan.verificationUninstallKeys.length, 2);
  assert.equal(plan.cleanupDirs.length, 1);
  const [custom] = await adapter.cleanupPlans([pack()]);
  assert.equal(custom.verificationDirs, undefined);
});
test('导入清单持久化；导入非法配置不会覆盖原清单', async t => {
  const { manager, userData } = await setup(t);
  await assert.rejects(manager.save(catalog([pack('one', { sha256: 'bad' })])), /SHA/);
  const restored = await new CaManager({ userData }).init(); assert.equal(restored.list()[0].region, '测试地区'); assert.equal(restored.list()[0].automatic, true);
});
test('CA下载不携带管理服务凭据，并拒绝HTTPS降级重定向', async t => {
  const { directory } = await fixture(t); const original = global.fetch; const calls = [];
  t.after(() => { global.fetch = original; });
  global.fetch = async (url, options) => { calls.push({ url: String(url), options }); return new Response(null, { status: 302, headers: { location: 'http://insecure.example/setup.exe' } }); };
  await assert.rejects(downloadAnonymous('https://example.com/ca', path.join(directory, 'download'), { onProgress() {} }), /HTTPS/);
  assert.equal(calls.length, 1); assert.equal(calls[0].options.headers, undefined);
});
test('执行器运行时允许CA安装卸载，不探测或停止执行器', async () => {
  const calls = [];
  const context = { runtime: { desired: true, status: 'Running', async probe() { throw Error('不应探测'); }, async stop() { throw Error('不应停止'); } }, run: async (_label, operation) => operation(), ca: { async operate(id, action) { calls.push([id, action]); return { message: 'ok' }; } } };
  await RuntimeApp.prototype.caOperate.call(context, 'region-ca', 'install');
  await RuntimeApp.prototype.caOperate.call(context, 'region-ca', 'uninstall');
  assert.deepEqual(calls, [['region-ca','install'],['region-ca','uninstall']]);
  assert.equal(context.runtime.status, 'Running'); assert.equal(context.runtime.desired, true);
});

test('向导配置及禁止重启参数校验，旧青岛配置迁移不覆盖显式设置', async t => {
  assert.throws(() => validateCatalog(catalog([pack('one', { installArgs: ['/forcerestart'] })])), /强制重启/);
  assert.throws(() => validateCatalog(catalog([pack('one', { uninstallArgs: ['REBOOT=Force'] })])), /强制重启/);
  assert.throws(() => validateCatalog(catalog([pack('one', { wizard: { enabled: true, windowTitles: [] } })])), /窗口标题/);
  const { manager, userData } = await setup(t);
  await manager.save(catalog([pack('one', { automatic: false, installArgs: [], wizard: { enabled: true, windowTitles: ['测试CA安装'], timeoutSeconds: 60 } })]));
  assert.equal(manager.list()[0].automatic, true); assert.equal(manager.list()[0].automationMode, 'wizard');
  const defaultCatalog = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'));
  delete defaultCatalog[0].packages[0].wizard;
  await fs.writeFile(path.join(userData, 'ca-catalog.json'), JSON.stringify(defaultCatalog));
  const migrated = await new CaManager({ userData }).init(); assert.equal(migrated.list()[0].automationMode, 'wizard');
  defaultCatalog[0].packages[0].wizard = null;
  await fs.writeFile(path.join(userData, 'ca-catalog.json'), JSON.stringify(defaultCatalog));
  const explicitManual = await new CaManager({ userData }).init(); assert.equal(explicitManual.list()[0].automationMode, 'manual');
});
test('1641不视为成功，不继续清理；3010仅提示稍后重启', async t => {
  const { manager, adapter, calls } = await setup(t);
  adapter.execute = async () => ({ code: 1641 });
  await assert.rejects(manager.operate('region-ca', 'install'), /请求发起系统重启/); assert.deepEqual(calls, []);
  adapter.execute = async () => ({ code: 3010 });
  const result = await manager.operate('region-ca', 'install'); assert.equal(result.rebootRequired, true); assert.match(result.message, /本次未重启/);
});
test('Windows向导策略：不点击立即重启、重复按钮和含糊的重启提示', { skip: process.platform !== 'win32' }, async () => {
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '../scripts/ca-wizard-smoke.ps1'), '-PolicyOnly'], { windowsHide: true, timeout: 30000 });
  const cases = JSON.parse(result.stdout.replace(/^\uFEFF/, ''));
  assert.equal(cases.length, 43);
  assert.equal(cases.find(c => c.name === 'huizhou-prerequisites').kind, 'invoke');
  assert.equal(cases.find(c => c.name === 'huizhou-prerequisites-other-profile').kind, 'wait');
  assert.equal(cases.find(c => c.name === 'dongguan-inno-welcome').kind, 'invoke');
  assert.equal(cases.find(c => c.name === 'uninstall-success-confirm').kind, 'invoke');
  assert.equal(cases.find(c => c.name === 'uninstall-success-confirm-progress').kind, 'invoke');
  assert.equal(cases.find(c => c.name === 'uninstall-complete-close-cn').kind, 'invoke');
  assert.equal(cases.find(c => c.name === 'uninstall-complete-close-en').kind, 'invoke');
  assert.equal(cases.find(c => c.name === 'uninstall-disabled-close').kind, 'wait');
  assert.equal(cases.find(c => c.name === 'uninstall-hidden-close').kind, 'wait');
  assert.equal(cases.find(c => c.name === 'uninstall-close-reboot').kind, 'pause');
  assert.equal(cases.find(c => c.name === 'restart-only-yes').kind, 'pause');
  assert.equal(cases.find(c => c.name === 'later-radio').kind, 'select');
  assert.equal(cases.find(c => c.name === 'qingdao-welcome').kind, 'invoke');
  assert.equal(cases.find(c => c.name === 'qingdao-reboot-finish').kind, 'select');
  assert.equal(cases.find(c => c.name === 'next-reboots').kind, 'pause');
  assert.equal(cases.find(c => c.name === 'restart-required-next').kind, 'pause');
  assert.equal(cases.find(c => c.name === 'qingdao-dll-busy').kind, 'pause');
  assert.equal(cases.find(c => c.name === 'install-fullwidth').kind, 'invoke');
  assert.equal(cases.find(c => c.name === 'reboot-button-fullwidth').kind, 'pause');
});

test('Inno/VCL原生控件：下一步、许可、稍后重启和取消重启勾选', { skip: process.platform !== 'win32' }, async () => {
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '../scripts/ca-vcl-smoke.ps1')], { windowsHide: true, timeout: 45000 });
  const actual = JSON.parse(result.stdout.replace(/^\uFEFF/, ''));
  assert.equal(actual.code, 0);
  assert.equal(actual.wizardClicks, 7);
  assert.equal(actual.restartDeferred, true);
  assert.equal(actual.rebootBlocked, true);
});

test('苏州内置CA：官方ZIP、双层校验、Inno参数和专用清理范围完整', async () => {
  const records = validateCatalog(JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8')));
  const record = records.find(item => item.id === 'suzhou-gjj'); const p = record.packages[0];
  assert.equal(p.url, 'https://dw.gjj.suzhou.gov.cn/corpor/template/login/ish01/file/ca_drive.zip');
  assert.equal(p.archiveEntry, 'SZClient1.0.2026.0126.exe'); assert.equal(p.installerKind, 'inno'); assert.equal(p.automatic, true);
  assert.ok(p.installArgs.includes('/NORESTART')); assert.ok(p.uninstallArgs.includes('/NORESTART')); assert.equal(p.wizard.enabled, true);
  assert.ok(p.cleanupDirs.includes('%APPDATA%\\SZGXCA')); assert.ok(!p.cleanupDirs.some(d => /Windows|System32/i.test(d)));
  assert.match(record.installNotice, /USBKey/);
  assert.throws(() => validateRegistry('HKLM:\\Software\\WOW6432Node\\Microsoft\\Crypto'), /专用/);
  assert.doesNotThrow(() => validateRegistry('HKLM:\\Software\\WOW6432Node\\SZGXCA\\App'));
  assert.throws(() => validateCatalog(catalog([pack('one', { installerKind: 'inno', installDirectory: '%PROGRAMFILES%\\Other' })])), /专用目录/);
  assert.throws(() => validateCatalog(catalog([pack('one', { uninstallKey: 'bad' })])), /卸载标识/);
});
test('升级为旧用户补入苏州，保留自定义内容；主动移除后不重复补入', async t => {
  const { userData } = await fixture(t);const defaults=JSON.parse(await fs.readFile(path.join(__dirname,'../assets/ca/catalog.json'),'utf8'));
  const old=structuredClone(defaults[0]);old.name='自定义青岛名称';
  await fs.writeFile(path.join(userData,'ca-catalog.json'),JSON.stringify([old]));
  const upgraded=await new CaManager({userData}).init();assert.equal(upgraded.records.length,defaults.length);assert.equal(upgraded.records[0].name,'自定义青岛名称');
  assert.ok(upgraded.records.some(r=>r.id==='suzhou-gjj'));
  await upgraded.save([old]);const restored=await new CaManager({userData}).init();assert.equal(restored.records.length,1);
});
test('苏州运行命令包含实际展开目录及禁止重启参数，检测包含产品卸载标识', {skip:process.platform!=='win32'}, async () => {
  const {CaWindows}=require('../src/ca-windows');const p=validateCatalog(JSON.parse(await fs.readFile(path.join(__dirname,'../assets/ca/catalog.json'),'utf8'))).find(r=>r.id==='suzhou-gjj').packages[0];
  const adapter=new CaWindows();const scripts=[];adapter.admin=async script=>{scripts.push(script);return {code:0}};
  await adapter.execute(p,'install','C:\\CA test\\sz.exe');await adapter.execute(p,'uninstall');
  assert.ok(scripts[0].includes('/DIR='+adapter.plan(p).installDirectory));
  for(const s of scripts){assert.ok(s.includes('/NORESTART'));assert.ok(s.includes('[CaNoReboot]::Initialize()'));}
  assert.ok(scripts[1].includes('unins000.exe'));
  adapter.powershell=async script=>{assert.ok(script.includes('Get-Product $p.uninstallKey'));return '{"installed":false,"residue":false}'};await adapter.inspect(p);
});

test('CA安装失败重试及卸载后重装复用安装包，重启管理器后仍可离线安装', async t => {
  const { manager, adapter, userData } = await setup(t); let downloads=0;
  manager.download=async (_url,target)=>{downloads++;await fs.writeFile(target,payload)};
  const execute=adapter.execute.bind(adapter);let fail=true;
  adapter.execute=async (...args)=>{if(fail){fail=false;return {code:1602}}return execute(...args)};
  await assert.rejects(manager.operate('region-ca','install'),/1602/);
  await manager.operate('region-ca','install');await manager.operate('region-ca','uninstall');await manager.operate('region-ca','install');
  assert.equal(downloads,1);
  const restored=await new CaManager({userData,adapter,download:async()=>{throw Error('不应访问网络')}}).init();
  const phases=[];const file=await restored.prepare(restored.records[0].packages[0],data=>phases.push(data.stage));
  assert.deepEqual(await fs.readFile(file),payload);assert.ok(phases.includes('cache'));assert.ok(!phases.includes('download'));
});
test('ZIP缓存可修复丢失或损坏的EXE，只有相关缓存均不可用才重新下载', async t => {
  const {manager}=await setup(t);const zip=new AdmZip();zip.addFile('CA/setup.exe',payload);const bytes=zip.toBuffer();
  const p=pack('one',{archiveEntry:'CA/setup.exe',installerSha256:hash(payload),sha256:hash(bytes)});let downloads=0;
  manager.download=async (_url,target)=>{downloads++;await fs.writeFile(target,bytes)};
  const installer=await manager.prepare(p);await manager.prepare(p);assert.equal(downloads,1);
  await fs.rm(installer);await manager.prepare(p);assert.equal(downloads,1);
  await fs.writeFile(installer,'corrupt');await manager.prepare(p);assert.equal(downloads,1);assert.deepEqual(await fs.readFile(installer),payload);
  const archive=path.join(path.dirname(installer),p.sha256+'.zip');await fs.rm(archive);
  await manager.prepare(p);assert.equal(downloads,1);
  await fs.writeFile(installer,'corrupt');await fs.writeFile(archive,'corrupt');await manager.prepare(p);assert.equal(downloads,2);
});
test('直接安装包缓存损坏时重下，版本哈希变更独立下载；错误下载不进入缓存执行', async t => {
  const {manager,calls}=await setup(t);let downloads=0;let bytes=payload;
  manager.download=async (_url,target)=>{downloads++;await fs.writeFile(target,bytes)};
  const p=pack();const target=await manager.prepare(p);await fs.writeFile(target,'tampered');await manager.prepare(p);assert.equal(downloads,2);
  bytes=Buffer.from('new version');const next={...p,sha256:hash(bytes)};const updated=await manager.prepare(next);assert.notEqual(updated,target);assert.equal(downloads,3);
  await fs.writeFile(updated,'tampered again');bytes=Buffer.from('invalid response');
  await assert.rejects(manager.prepare(next),/校验失败/);assert.deepEqual(calls,[]);await assert.rejects(fs.access(updated));
});

test('兼容旧版仅剩EXE的缓存，不需要重新下载ZIP', async t => {
  const {manager,userData}=await setup(t);const p=pack('one',{archiveEntry:'CA/setup.exe',installerSha256:hash(payload),sha256:'a'.repeat(64)});
  const legacy=path.join(userData,'ca-cache',p.sha256+'.exe');await fs.mkdir(path.dirname(legacy),{recursive:true});await fs.writeFile(legacy,payload);
  manager.download=async()=>{throw Error('不应下载旧版已缓存的安装包')};assert.equal(await manager.prepare(p),legacy);
});
test('同一ZIP内多个EXE使用不同缓存路径，只下载一次且安装时不会相互覆盖', async t => {
  const {manager,adapter,states}=await setup(t);const zip=new AdmZip();const second=Buffer.from('another installer');zip.addFile('one.exe',payload);zip.addFile('two.exe',second);const archive=zip.toBuffer();
  const packages=[pack('one',{archiveEntry:'one.exe',sha256:hash(archive),installerSha256:hash(payload)}),pack('two',{archiveEntry:'two.exe',sha256:hash(archive),installerSha256:hash(second)})];
  await manager.save(catalog(packages));let downloads=0;const paths=[];
  manager.download=async(_url,target)=>{downloads++;await fs.writeFile(target,archive)};
  adapter.execute=async(p,action,file)=>{paths.push(file);assert.equal(hash(await fs.readFile(file)),p.installerSha256);states.set(p.id,{installed:true,residue:true});return {code:0}};
  await manager.operate('region-ca','install');assert.equal(downloads,1);assert.equal(paths.length,2);assert.notEqual(paths[0],paths[1]);
});

test('管理员助手仅等待操作进程，不等待安装后常驻服务，并读取操作结果', async () => {
  const { CaWindows } = require('../src/ca-windows');
  const adapter = new CaWindows(); let helper;
  adapter.powershell = async script => {
    if (script.includes('GetCurrent().User.Value')) return 'S-1-5-21-test';
    assert.ok(script.includes('$p.WaitForExit()'));
    assert.ok(!script.includes('-Wait -PassThru'));
    helper = script.match(/'-File','"([^"]+)"'/)[1];
    const body = await fs.readFile(helper, 'utf8');
    const result = body.match(/Set-Content -LiteralPath '([^']+result.json)'/)[1];
    await fs.writeFile(result, JSON.stringify({ ok: true, data: { code: 0 } }));
    return '0';
  };
  assert.deepEqual(await adapter.admin('@{code=0}'), { code: 0 });
  await assert.rejects(fs.access(helper), { code: 'ENOENT' });
});

test('青岛旧用户向导补入证书后台服务，保留自定义标题和超时', async t => {
  const { userData } = await fixture(t);
  const defaults = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'));
  const old = defaults[0]; const wizard = old.packages[0].wizard;
  wizard.ignoreProcessNames = ['SDCADCA.exe', 'SDCAWebServer.exe'];
  wizard.windowTitles = ['我的青岛向导']; wizard.timeoutSeconds = 120;
  await fs.writeFile(path.join(userData, 'ca-catalog.json'), JSON.stringify([old]));
  const manager = await new CaManager({ userData }).init();
  const upgraded = manager.records[0].packages[0].wizard;
  assert.ok(upgraded.ignoreProcessNames.includes('SDCACRWebServer.exe'));
  assert.deepEqual(upgraded.windowTitles, ['我的青岛向导']); assert.equal(upgraded.timeoutSeconds, 120);
});

test('成都CA官方Qt包：静默安装、卸载参数及向导兜底，命令不混入Inno参数', async () => {
  const { CaWindows } = require('../src/ca-windows');
  const rows = validateCatalog(JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8')));
  const row = rows.find(r => r.id === 'chengdu-gjj'); const p = row.packages[0];
  assert.equal(p.url, 'https://cdn.scca.com.cn/Files/sccpInstaller.zip');
  assert.equal(p.sha256, '317e30fc6160517fb20bc887321945f499653dfbbcd59255938c2ce7505bc791');
  assert.equal(p.installerSha256, '5c584d2ada6a5166bd4e3c75cc45f37d0345f38acb78c09330b58ede8c8e9eeb');
  assert.equal(p.archiveEntry, 'sccpInstaller.exe'); assert.equal(p.installerKind, 'qt-ifw');
  assert.ok(p.automatic && p.wizard.enabled);
  assert.ok(p.installArgs.includes('install') && p.installArgs.includes('--accept-licenses'));
  assert.ok(p.uninstallArgs.includes('purge'));
  assert.ok(!p.installArgs.includes('--accept-messages')); // No blanket confirmation of restart/error prompts.
  const adapter = new CaWindows(); const scripts = [];
  adapter.plan = p => ({ ...p, installDirectory: 'C:\\CA Test\\scca\\sccp' });
  adapter.admin = async script => { scripts.push(script); return { code: 0 }; };
  await adapter.execute(p, 'install', 'C:\\test\\sccpInstaller.exe');
  await adapter.execute(p, 'uninstall');
  assert.ok(scripts[0].includes('--root') && scripts[0].includes('C:\\CA Test\\scca\\sccp'));
  assert.ok(scripts.every(s => !s.includes('/DIR=') && !s.includes('/NORESTART') && s.includes('[CaNoReboot]::Initialize()') && s.includes('Invoke-CaWizardLoop')));
  assert.ok(scripts.every(s => s.includes('$start.CreateNoWindow=$true')));
});

test('成都升级补入一次，保留其他地区及自定义名称，主动删除不恢复', async t => {
  const { userData } = await fixture(t);
  const defaults = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'));
  const old = defaults.filter(r => r.id !== 'chengdu-gjj'); old[0].name = '自定义青岛名称';
  await fs.writeFile(path.join(userData, 'ca-catalog.json'), JSON.stringify(old));
  await fs.writeFile(path.join(userData, 'ca-builtins.json'), JSON.stringify(old.map(r => r.id)));
  const manager = await new CaManager({ userData }).init();
  assert.equal(manager.list().find(r => r.id === 'chengdu-gjj').automationMode, 'silent');
  assert.equal(manager.records[0].name, '自定义青岛名称');
  await manager.save(manager.records.filter(r => r.id !== 'chengdu-gjj'));
  const restored = await new CaManager({ userData }).init();
  assert.ok(!restored.records.some(r => r.id === 'chengdu-gjj'));
});

test('南昌单位CA仅包含海泰和JIT，系统路径例外只允许固定厂商配置', async () => {
  const rows = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'));
  const record = validateCatalog(rows).find(r => r.id === 'nanchang-gjj');
  assert.equal(record.packages.length, 2);
  const [haitai, jit] = record.packages;
  assert.equal(haitai.archiveEntry, '江西CA海泰用户工具.exe'); assert.equal(jit.archiveEntry, 'JITComVCTK_S2.1.13.4.exe');
  assert.equal(haitai.sha256, '38ce5be890dd2983cca9b4c7e73dc381bc21e6084892f658d90fcb67bb1a496e');
  assert.equal(haitai.archiveEntryEncoding, 'gb18030'); assert.equal(haitai.automatic, true);
  assert.equal(jit.automatic, false); assert.equal(jit.wizard.enabled, true);
  assert.deepEqual(haitai.cleanupDirs, []); assert.ok(haitai.vendorOnlyCleanup && jit.vendorOnlyCleanup);
  assert.throws(() => validateCatalog(catalog([{ ...haitai, uninstallFile: '%SYSTEMROOT%\\System32\\other.exe' }])) , /固定/);
  assert.throws(() => validateCatalog(catalog([{ ...haitai, cleanupDirs: ['%PROGRAMFILES%\\Other'] }])) , /固定/);
  assert.throws(() => validateCatalog(catalog([{ ...haitai, vendorOnlyCleanup: false }])) , /专用目录/);
  const { assertCaSafe } = require('../src/ca-safety');
  assert.throws(() => assertCaSafe({ ...haitai, vendorOnlyCleanup: false }), /固定/);
});

test('南昌升级自动补入一次，保留其他地区，主动移除后不恢复', async t => {
  const { userData } = await fixture(t);
  const defaults = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'));
  const old = defaults.filter(r => r.id !== 'nanchang-gjj');
  await fs.writeFile(path.join(userData, 'ca-catalog.json'), JSON.stringify(old));
  await fs.writeFile(path.join(userData, 'ca-builtins.json'), JSON.stringify(old.map(r => r.id)));
  const manager = await new CaManager({ userData }).init();
  assert.equal(manager.list().find(r => r.id === 'nanchang-gjj').automationMode, 'wizard');
  await manager.save(manager.records.filter(r => r.id !== 'nanchang-gjj'));
  assert.ok(!(await new CaManager({ userData }).init()).records.some(r => r.id === 'nanchang-gjj'));
});

test('南昌厂商卸载不递归清理系统文件，复查范围来自固定策略', { skip: process.platform !== 'win32' }, async () => {
  const { CaWindows } = require('../src/ca-windows'); const adapter = new CaWindows();
  const p = require('../src/ca-vendor-profiles.json')[0];
  adapter.powershell = async () => '[]';
  const [plan] = await adapter.cleanupPlans([p]);
  assert.equal(plan.verificationFiles.length, 12); assert.equal(plan.verificationRegistry.length, 2);
  adapter.admin = async script => {
    const invocation = script.slice(script.lastIndexOf('$plan=ConvertFrom-Json'));
    assert.ok(invocation.includes('Clear-CaEmptyDirectories'));
    assert.ok(!invocation.includes('Remove-Item') && !invocation.includes('Clear-CaOwnedIntegration'));
  };
  await adapter.cleanup(p);
  const { execFile } = require('node:child_process'); const { promisify } = require('node:util');
  const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '../scripts/ca-vendor-policy.ps1')], { windowsHide: true, timeout: 15000 });
  assert.match(result.stdout, /ok/);
});

test('天津公积金与社保共用已校验的Inno包，配置官方路径及禁止重启参数', async () => {
  const records = validateCatalog(JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8')));
  const record = records.find(r => r.id === 'tianjin-gjj-sb'); const p = record.packages[0];
  assert.match(record.system, /公积金/); assert.match(record.system, /社会保险/); assert.equal(record.packages.length, 1);
  assert.equal(p.url, 'https://www.tjzhca.com/Home/DownLoad?Id=2512');
  assert.equal(p.sha256, 'dbc6baad90ed6ca9d3a3a94bfdd5226a801fab2f35cc0e61dc6e7925670e7016');
  assert.equal(p.installerKind, 'inno'); assert.equal(p.automatic, true); assert.equal(p.minDotNetRelease, 378389);
  assert.equal(p.uninstallKey, '{8BBF2C06-32E7-49EA-B8BB-CB7E6CABC492}_is1');
  assert.equal(p.detectFile, '%PROGRAMFILES(X86)%\\ZHCA\\XCAClient2\\XCAClient.exe');
  assert.equal(p.uninstallFile, '%PROGRAMFILES(X86)%\\ZHCA\\XCAClient2\\unins000.exe');
  assert.ok(p.installArgs.includes('/NORESTART')); assert.ok(p.uninstallArgs.includes('/NORESTART'));
  assert.ok(p.wizard.ignoreProcessNames.includes('XSignService.exe'));
  assert.ok(!p.cleanupDirs.some(dir => /System32|Windows|^%APPDATA%\\ZHCA$/i.test(dir)));
  assert.match(record.installNotice, /IE/); assert.match(record.installNotice, /共用/);
  assert.throws(() => validateCatalog(catalog([pack('one', { minDotNetRelease: '378389' })])), /最低版本/);
});

test('天津升级补入一次，保留已有清单，主动移除后不重复添加', async t => {
  const { userData } = await fixture(t);
  const defaults = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'));
  const old = defaults.filter(r => r.id !== 'tianjin-gjj-sb'); old[0].name = '保留自定义青岛';
  await fs.writeFile(path.join(userData, 'ca-catalog.json'), JSON.stringify(old));
  await fs.writeFile(path.join(userData, 'ca-builtins.json'), JSON.stringify(old.map(r => r.id)));
  const manager = await new CaManager({ userData }).init();
  assert.equal(manager.records.length, defaults.length); assert.equal(manager.records[0].name, '保留自定义青岛');
  assert.equal(manager.list().find(r => r.id === 'tianjin-gjj-sb').automationMode, 'silent');
  await manager.save(old);
  const restored = await new CaManager({ userData }).init();
  assert.equal(restored.records.length, old.length); assert.ok(!restored.records.some(r => r.id === 'tianjin-gjj-sb'));
});

test('天津命令在启动前检查.NET，卸载不要求.NET并保持专用清理范围', { skip: process.platform !== 'win32' }, async () => {
  const { CaWindows } = require('../src/ca-windows');
  const p = validateCatalog(JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'))).find(r => r.id === 'tianjin-gjj-sb').packages[0];
  const adapter = new CaWindows(); const scripts = [];
  adapter.admin = async script => { scripts.push(script); return { code: 0 }; };
  await adapter.execute(p, 'install', 'C:\\test\\tianjin.exe'); await adapter.execute(p, 'uninstall');
  assert.ok(scripts[0].indexOf('Assert-CaPrerequisites $plan;') < scripts[0].indexOf('[Diagnostics.Process]::Start'));
  assert.ok(!scripts[1].includes('Assert-CaPrerequisites $plan;'));
  assert.ok(scripts[0].includes('/DIR=' + adapter.plan(p).installDirectory));
  for (const script of scripts) { assert.ok(script.includes('/NORESTART')); assert.ok(script.includes('[CaNoReboot]::Initialize()')); }
});

test('天津.NET预检拒绝缺失依赖，接受4.5以上版本，其他驱动不受影响', { skip: process.platform !== 'win32' }, async () => {
  const { CaWindows } = require('../src/ca-windows'); const adapter = new CaWindows();
  const result = await adapter.powershell(`
    function Get-ItemProperty { param($LiteralPath,$Name,$ErrorAction); return @{Release=$script:release} }
    $script:release=0; $blocked=$false
    try { Assert-CaPrerequisites @{minDotNetRelease=378389} } catch { $blocked=$_.Exception.Message -like '*.NET Framework*' }
    if(!$blocked){throw '缺少依赖时未阻止安装'}
    $script:release=528040; Assert-CaPrerequisites @{minDotNetRelease=378389}
    $script:release=0; Assert-CaPrerequisites @{}
    'ok'
  `);
  assert.equal(result, 'ok');
});

test('GBK中文ZIP安装程序可按原始文件名准确提取，仍执行内外两层校验', async t => {
  const { manager, userData } = await setup(t); const zip = new AdmZip();
  zip.addFile('placeholder.exe', payload);
  const entry = zip.getEntries()[0]; entry.entryName = Buffer.from('b2e2cad42e657865', 'hex'); entry.header.flags = 0;
  const bytes = zip.toBuffer();
  const p = pack('one', { archiveEntry: '测试.exe', archiveEntryEncoding: 'gb18030', sha256: hash(bytes), installerSha256: hash(payload) });
  await manager.save(catalog([p])); const restored = await new CaManager({ userData }).init();
  assert.equal(restored.records[0].packages[0].archiveEntryEncoding, 'gb18030');
  let downloads = 0; manager.download = async (_url, target) => { downloads++; await fs.writeFile(target, bytes); };
  const file = await manager.prepare(manager.records[0].packages[0]); assert.deepEqual(await fs.readFile(file), payload);
  await manager.prepare(p); assert.equal(downloads, 1);
  assert.throws(() => validateCatalog(catalog([pack('one', { archiveEntryEncoding: 'gb18030' })])), /文件名编码/);
  assert.throws(() => validateCatalog(catalog([{ ...p, archiveEntryEncoding: 'arbitrary' }])), /文件名编码/);
});

test('历史东莞包保持校验及拦截所需的精确元数据', async () => {
  const records = validateCatalog([retiredRecord('dongguan-gjj')]);
  const r = records.find(r => r.id === 'dongguan-gjj'); const p = r.packages[0];
  assert.match(r.region, /东莞/); assert.match(r.system, /公积金/);
  const url = new URL(p.url); assert.equal(url.hostname, 'wb.dggjj.dg.gov.cn');
  assert.equal(url.searchParams.get('fileName'), 'CaKeyDriver.zip');
  assert.equal(url.searchParams.get('fileNameCN'), 'CA证书驱动（Windows版本）');
  assert.equal(p.sha256, '69cfeceadb15c35e26394cf955b5fb85a45ee676369f6f44c36386ead79b7e65');
  assert.equal(p.archiveEntry, '20260327东莞公积金驱动SZCA_Setup_GJJ(3.7.1.9).exe');
  assert.equal(p.archiveEntryEncoding, 'gb18030'); assert.equal(p.installerKind, 'inno');
  assert.ok(p.installArgs.includes('/NORESTART') && p.uninstallArgs.includes('/NORESTART'));
  assert.ok(p.wizard.windowTitles.includes('CA证书应用环境')); assert.ok(p.wizard.windowTitles.includes('NETCA'));
  assert.ok(p.wizard.ignoreProcessNames.includes('SZCACertService.exe'));
  assert.equal(p.cleanupDirs.length, 2); assert.ok(!p.cleanupDirs.some(d => /System32|NETCA|USBKey Drivers/i.test(d)));
  assert.match(r.installNotice, /共用/);
});

test('新用户不含东莞两条，旧清单升级移除并持久化，保留其他地区和自定义项', async t => {
  const { userData } = await fixture(t);
  const defaults = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'));
  assert.equal(defaults.length, 8); assert.ok(!defaults.some(r => ['dongguan-gjj','dongguan-gjj-compat'].includes(r.id))); assert.equal(defaults.filter(r => r.region.includes('东莞')).length, 1);
  defaults[0].name = '保留青岛自定义名称';
  const custom = { ...catalog()[0], id: 'custom-region' };
  const old = [...defaults, retiredRecord('dongguan-gjj'), retiredRecord('dongguan-gjj-compat'), custom];
  await fs.writeFile(path.join(userData, 'ca-catalog.json'), JSON.stringify(old));
  await fs.writeFile(path.join(userData, 'ca-builtins.json'), JSON.stringify(old.map(r => r.id)));
  const manager = await new CaManager({ userData }).init();
  assert.deepEqual(manager.records.map(r => r.id), [...defaults, custom].map(r => r.id));
  assert.equal(manager.records[0].name, '保留青岛自定义名称');
  const saved = JSON.parse(await fs.readFile(path.join(userData, 'ca-catalog.json'), 'utf8'));
  assert.deepEqual(saved.map(r => r.id), manager.records.map(r => r.id));
  await assert.rejects(manager.save(old), /已移除/);
  const restored = await new CaManager({ userData }).init(); assert.deepEqual(restored.records, manager.records);
});

test('东莞已知问题包在下载、检测、执行和清理之前拦截，重命名导入也不能绕过', async t => {
  const { manager, adapter } = await setup(t);
  const defaults = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'));
  const original = retiredRecord('dongguan-gjj');
  const imported = structuredClone(original); imported.id = 'renamed-driver'; imported.safetyBlock = ''; imported.packages[0].automatic = true;
  await manager.save([imported]);
  let calls = 0;
  adapter.inspect = adapter.execute = adapter.cleanup = manager.download = async () => { calls++; throw Error('不应接触驱动'); };
  for (const action of ['install', 'uninstall']) await assert.rejects(manager.operate(imported.id, action), /蓝屏/);
  await assert.rejects(manager.prepare(manager.records[0].packages[0]), /蓝屏/);
  assert.equal(calls, 0); assert.equal(manager.list()[0].automationMode, 'blocked'); assert.equal(manager.list()[0].automatic, false);
  assert.match(manager.list()[0].safetyBlock, /0x0000003B/);
});

test('Windows适配器自身也拦截问题包，缓存EXE与原ZIP哈希均覆盖', async () => {
  const { CaWindows } = require('../src/ca-windows'); const { assertCaSafe } = require('../src/ca-safety');
  const adapter = new CaWindows(); let elevated = false;
  adapter.admin = async () => { elevated = true; throw Error('不应提权'); };
  const direct = pack('renamed', { sha256: 'AEB1F279C904550128F118B41F7F3C14881E10E3FD5C31AE44D0CB3A9666351B' });
  for (const action of ['install', 'uninstall']) await assert.rejects(adapter.execute(direct, action, 'C:\\cached.exe'), /蓝屏/);
  await assert.rejects(adapter.cleanup(direct), /蓝屏/); assert.equal(elevated, false);
  assert.throws(() => assertCaSafe(pack('one', { installerSha256: direct.sha256 })), /蓝屏/);
  assert.throws(() => assertCaSafe(pack('forged', { uninstallFile: '%PROGRAMFILES(X86)%\\SZCA\\SZCA Certificate Management Tool\\unins000.exe' })), /蓝屏/);
  assert.throws(() => assertCaSafe(pack('nested', { sha256: 'e02c22c4c15c96c8e2044cc47fcd41afc2e269854ab608c93ea736144e10970e' })), /蓝屏/);
  assert.doesNotThrow(() => assertCaSafe(pack('unrelated')));
});

test('整体验证发现前一组件被后续组件重新创建时，不报告卸载成功', async t => {
  const { manager, adapter, states } = await setup(t, [pack('one'), pack('two')]);
  for (const p of ['one', 'two']) states.set(p, { installed: true, residue: true });
  const cleanup = adapter.cleanup.bind(adapter);
  adapter.cleanup = async p => { await cleanup(p); if (p.id === 'one') states.set('two', { installed: false, residue: true, remaining: [{ kind: '服务', item: 'ResidualService' }] }); };
  await assert.rejects(manager.operate('region-ca', 'uninstall'), /ResidualService/);
  assert.equal(manager.list()[0].cleanupVerified, false);
  const report = JSON.parse(await fs.readFile(path.join(manager.userData, 'ca-uninstall-last.json'), 'utf8'));
  assert.equal(report.reports.length, 2); assert.equal(report.reports[1].residue, true);
  await manager.refresh(); assert.equal(manager.list()[0].status, '未确认清理');
  assert.match(manager.list()[0].detail, /ResidualService/);
});

test('卸载检查异常或结果缺失均不得报告干净，3010不得继续强制清理', async t => {
  const { manager, adapter, states, calls } = await setup(t);
  adapter.verifyRemoved = async () => { throw Error('服务检查被拒绝'); };
  await assert.rejects(manager.operate('region-ca', 'uninstall'), /检查被拒绝/);
  adapter.verifyRemoved = async () => [];
  await assert.rejects(manager.operate('region-ca', 'uninstall'), /结果不完整/);
  states.set('one', { installed: true, residue: true }); calls.length = 0;
  adapter.execute = async () => ({ code: 3010 });
  await assert.rejects(manager.operate('region-ca', 'uninstall'), /尚未确认卸载干净/);
  assert.equal(manager.list()[0].status, '卸载待重启'); assert.equal(manager.list()[0].cleanupVerified, false);
  assert.deepEqual(calls, []);
});

test('Windows清理策略只删除归属明确的注册，保留混合任务及其他产品', { skip: process.platform !== 'win32' }, async () => {
  const { execFile } = require('node:child_process'); const { promisify } = require('node:util');
  const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '../scripts/ca-cleanup-policy.ps1')], { windowsHide: true, timeout: 30000 });
  assert.equal(result.stdout.trim(), 'ok');
});

test('东莞兼容模式只允许固定的分离组件，接口包不包含桌面助手或子安装器', async t => {
  const { userData } = await fixture(t); const { compatProfile, caSafetyReason } = require('../src/ca-safety');
  const manager = await new CaManager({ userData, download: async () => { throw Error('内置组件不应下载整包'); } }).init();
  await manager.save([{ ...retiredRecord('dongguan-gjj-compat'), id: 'compat-fixture', packages: structuredClone(require('../src/ca-compat-profiles.json')) }]);
  const record = manager.records[0]; assert.equal(record.packages.length, 3);
  for (const p of record.packages) { assert.ok(compatProfile(p)); assert.equal(caSafetyReason(p), ''); const file = await manager.prepare(p); assert.equal(hash(await fs.readFile(file)), p.sha256); }
  const p = record.packages[2]; const zip = new AdmZip(await manager.prepare(p));
  assert.ok(zip.getEntry('SZCACertService.exe')); assert.ok(!zip.getEntries().some(e => /SZCAMonitor\.exe|^driver\//i.test(e.entryName)));
  assert.ok(record.packages[1].vendorOnlyCleanup);
  assert.throws(() => validateCatalog(catalog([{ ...p, sha256: 'a'.repeat(64) }])), /固定安装配置/);
  assert.throws(() => validateCatalog(catalog([{ ...record.packages[1], vendorOnlyCleanup: false }])), /固定安装配置/);
  assert.match(caSafetyReason(retiredRecord('dongguan-gjj').packages[0]), /蓝屏/);
});

test('东莞使用可见向导自动确认，旧静默配置升级后保留其他地区与名称', async t => {
  const { userData } = await fixture(t);
  const defaults = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8')).filter(r => r.id !== 'dongguan-gjj-rpa');
  const record = retiredRecord('dongguan-gjj-compat'); record.id = 'legacy-compat-fixture'; defaults.push(record);
  record.packages = structuredClone(require('../src/ca-compat-profiles-v1.json')); record.packages[0].name = '自定义USBKey名称';
  await fs.writeFile(path.join(userData, 'ca-catalog.json'), JSON.stringify(defaults));
  const manager = await new CaManager({ userData }).init();
  const upgraded = manager.records.find(r => r.id === record.id);
  assert.equal(manager.list().find(r => r.id === record.id).automationMode, 'wizard');
  assert.equal(upgraded.packages[0].name, '自定义USBKey名称');
  for (const p of upgraded.packages.filter(p => p.type === 'exe')) {
    assert.equal(p.automatic, false); assert.equal(p.wizard.enabled, true);
    assert.ok(p.installArgs.includes('/NORESTART'));
    assert.ok(!p.installArgs.some(arg => /silent|suppressmsgboxes/i.test(arg)));
  }
  const { CaWindows } = require('../src/ca-windows'); const adapter = new CaWindows();
  adapter.admin = async script => { assert.ok(script.includes('Invoke-CaWizardLoop')); assert.ok(script.includes('$start.CreateNoWindow=$false')); assert.ok(script.includes('/NORESTART')); return { code: 0, wizardClicks: 5 }; };
  await adapter.execute(upgraded.packages[0], 'install', 'C:\\cache\\driver.exe');
  assert.match(require('../src/ca-safety').caSafetyReason(retiredRecord('dongguan-gjj').packages[0]), /蓝屏/);
});

test('东莞单条RPA安装项升级补入一次，安装卸载均使用可见向导', async t => {
  const { userData } = await fixture(t);
  const defaults = JSON.parse(await fs.readFile(path.join(__dirname, '../assets/ca/catalog.json'), 'utf8'));
  const old = defaults.filter(r => r.id !== 'dongguan-gjj-rpa');
  await fs.writeFile(path.join(userData, 'ca-catalog.json'), JSON.stringify([...old, retiredRecord('dongguan-gjj'), retiredRecord('dongguan-gjj-compat')]));
  await fs.writeFile(path.join(userData, 'ca-builtins.json'), JSON.stringify([...old.map(r => r.id), 'dongguan-gjj', 'dongguan-gjj-compat']));
  const manager = await new CaManager({ userData }).init();
  assert.equal(manager.records.filter(r => r.region.includes('东莞')).length, 1);
  const record = manager.records.find(r => r.id === 'dongguan-gjj-rpa'); assert.equal(record.packages.length, 3);
  assert.equal(manager.list().find(r => r.id === record.id).automationMode, 'wizard');
  const { CaWindows } = require('../src/ca-windows'); const adapter = new CaWindows();
  const scripts = []; adapter.admin = async script => { scripts.push(script); return { code: 0 }; };
  for (const p of record.packages.filter(p => p.type === 'exe')) {
    for (const args of [p.installArgs, p.uninstallArgs]) { assert.ok(args.includes('/NORESTART')); assert.ok(!args.some(arg => /silent|suppressmsgboxes/i.test(arg))); }
    for (const action of ['install','uninstall']) await adapter.execute(p, action, 'C:\\cache\\driver.exe');
  }
  assert.equal(scripts.length, 4); assert.ok(scripts.every(script => script.includes('Invoke-CaWizardLoop') && script.includes('$start.CreateNoWindow=$false')));
  await manager.save(old);
  assert.ok(!(await new CaManager({ userData }).init()).records.some(r => r.id === record.id));
});

 test('南昌海泰旧配置补入内嵌WinRAR向导，重启后保留', async t => {
 const {userData}=await fixture(t);
 const rows=JSON.parse(await fs.readFile(path.join(__dirname,'../assets/ca/catalog.json'),'utf8'));
 const p=rows.find(r=>r.id==='nanchang-gjj').packages[0];
 p.wizard.windowTitles=p.wizard.windowTitles.filter(x=>x!=='WinRAR self-extracting archive');
 await fs.writeFile(path.join(userData,'ca-catalog.json'),JSON.stringify(rows));
 const manager=await new CaManager({userData}).init();
 assert.ok(manager.records.find(r=>r.id==='nanchang-gjj').packages[0].wizard.windowTitles.includes('WinRAR self-extracting archive'));
 const saved=JSON.parse(await fs.readFile(path.join(userData,'ca-catalog.json'),'utf8'));
 assert.ok(saved.find(r=>r.id==='nanchang-gjj').packages[0].wizard.windowTitles.includes('WinRAR self-extracting archive'));
});
