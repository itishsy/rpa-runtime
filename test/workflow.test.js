'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { RuntimeApp } = require('../src/runtime-app');
const { Api } = require('../src/api');
const { Updater, COMPONENTS } = require('../src/updater');
const { Runtime } = require('../src/runtime');
const { Logger } = require('../src/files');
const { fixture, server, fakeWindows, desktop } = require('./helpers');

test('完整工作流：登录、安装、启动、心跳停机、日志上传和认证过期', async t => {
  const zip = new AdmZip(); zip.addFile('bin/java.exe', Buffer.from('java')); zip.addFile('lib/runtime.dat', Buffer.from('lib'));
  let expired = false, nextCommand = '0', uploaded = false;
  let base;
  const remote = await server(t, (call, res, json) => {
    const url = call.url.pathname;
    if (url === '/api/oauth/token') {
      const management = call.url.searchParams.get('client_id') === 'rpa_console';
      return res.end(JSON.stringify({ access_token: management ? 'service-token' : 'platform-token', custId: 'tenant', custName: 'tenant' }));
    }
    if (url === '/api/oauth/check_token') return res.end(JSON.stringify({ active: true, exp: Math.floor(Date.now() / 1000) + 3600 }));
    if (expired) return json(null, 401);
    if (!url.startsWith('/download/')) assert.equal(call.headers.authorization, 'Bearer service-token');
    if (url === '/api/robot/client/check') return json(1);
    if (url === '/api/robot/client/install/dirs') return json('logs,cache,file,db,startup.bat,robot.exe');
    if (url === '/api/robot/download/startup.bat') return res.end('@echo off\r\nbin\\java -jar rpa-robot-0.0.1.jar');
    if (url.startsWith('/api/robot/client/latest/')) {
      const name = url.split('/').at(-1); const component = COMPONENTS.find(item => item.name === name);
      if (name === 'rpa-runtime') return json(null, 404);
      const fileName = name + (component.kind === 'jar' ? '.jar' : '.zip');
      return json({ version: '1.0.0', fileName, fileUrl: `${base}/download/${fileName}` });
    }
    if (url.startsWith('/download/')) {
      if (url.endsWith('.jar')) return res.end('java jar');
      if (url.endsWith('jre.zip')) return res.end(zip.toBuffer());
      const data = new AdmZip(); data.addFile('readme.txt', Buffer.from('component')); return res.end(data.toBuffer());
    }
    if (url === '/api/robot/client/heartbeat') { assert.equal(call.url.searchParams.get('machineCode'), 'test-device'); const command = nextCommand; nextCommand = '0'; return json(command); }
    if (url === '/api/robot/client/log') { assert.match(call.headers['content-type'], /multipart\/form-data/); assert.ok(call.body.includes(Buffer.from('name="file"'))); uploaded = true; return json('ok'); }
    return json('unknown', 404);
  }); base = remote.base;
  const { config, userData } = await fixture(t, { server: base + '/api', port: remote.port });
  const windows = fakeWindows(); let localAlive = false;
  windows.start = async () => { windows.starts++; localAlive = true; };
  windows.stop = async () => { windows.stops++; localAlive = false; };
  const service = await new RuntimeApp({ config, userData, version: '1.0.0', windows, desktop: desktop() }).init({ timers: false, autoConnect: false });
  t.after(async () => { await service.logger.queue; service.timers.forEach(clearInterval); });
  assert.equal(service.installed, false);
  await service.login({ username: 'tester', password: 'password&test' }); assert.equal(service.serviceAuthenticated, true);
  assert.equal(service.authenticated, false);
  await service.install({ overwrite: false, launchAtLogin: false }); assert.equal(service.installed, true);
  await assert.rejects(fs.access(path.join(config.settings.workPath, 'robot.exe')));
  assert.equal(config.get('rpa.robot-version'), '1.0.0');
  // Keep the network adapter for heartbeat, emulate only the local runtime endpoint.
  const originalRequest = service.api.request.bind(service.api);
  service.api.request = (endpoint, options) => options?.local ? (localAlive ? Promise.resolve(0) : Promise.reject(new Error('offline'))) : originalRequest(endpoint, options);
  const selected = await service.savePlatforms([{ name: '业务平台', url: base + '/api', username: 'business', password: 'business-password' }]);
  await service.switchPlatform(selected.platforms[0].id); assert.equal(windows.starts, 1);
  await service.healthTick(); assert.equal(service.runtime.status, 'Runnable'); assert.ok(service.lastHeartbeat);
  nextCommand = 'stop'; await service.healthTick(); assert.equal(service.runtime.status, 'Closed');
  await service.logger.queue;
  await service.uploadFile('logs/runtime.log'); assert.ok(uploaded);
  await assert.rejects(service.uploadFile('application.properties'), /配置/);
  assert.ok(!JSON.stringify(service.snapshot()).includes('service-token'));
  assert.ok(!JSON.stringify(service.snapshot()).includes('platform-token'));
  assert.ok(!JSON.stringify(service.snapshot()).includes('password&test'));
  expired = true; await assert.rejects(service.checkUpdates(), /登录/);
  assert.equal(service.serviceAuthenticated, false); assert.equal(service.authenticated, true); assert.equal(config.executorToken, 'platform-token');
  assert.equal(typeof service.usb, 'undefined'); assert.equal(typeof service.migrate, 'undefined');
});

test('任务执行中禁止更新，空闲时下载校验并替换 JAR，失败保留原文件', async t => {
  const remote = await server(t, (_call, res) => res.end('new-jar'));
  const { config } = await fixture(t, { server: remote.base });
  const root = config.settings.workPath; await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'rpa-robot-0.0.1.jar'), 'old-jar');
  const updater = new Updater(config, new Api(config), new Logger(root), '1.0.0', () => {}, async () => {});
  const item = { name: 'rpa-robot', title: '引擎', kind: 'jar', target: 'rpa-robot-0.0.1.jar', version: '2.0.0', fileName: 'engine.jar', fileUrl: remote.base + '/engine.jar', sha256: 'wrong' };
  await assert.rejects(updater.apply(item), /SHA/);
  assert.equal(await fs.readFile(path.join(root, item.target), 'utf8'), 'old-jar');
  delete item.sha256; await updater.apply(item);
  assert.equal(await fs.readFile(path.join(root, item.target), 'utf8'), 'new-jar'); assert.equal(config.get('rpa.robot-version'), '2.0.0');
  const service = await new RuntimeApp({ config, userData: root, version: '1.0.0', windows: fakeWindows(), desktop: desktop() }).init({ timers: false, autoConnect: false });
  service.serviceAuthenticated = true; service.runtime.setStatus('Running'); service.updater.available.set(item.name, item);
  await assert.rejects(service.applyUpdates(), /正在执行/);
  await service.logger.queue;
});

test('多目标文件替换失败时回滚已经替换的目标', async t => {
  const { config } = await fixture(t); const root = config.settings.workPath;
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'target'), 'original'); await fs.writeFile(path.join(root, 'new'), 'replacement');
  const updater = new Updater(config, null, null, '1.0.0', () => {}, async () => {});
  await assert.rejects(updater.swap([{ from: path.join(root, 'new'), to: path.join(root, 'target') }, { from: path.join(root, 'missing'), to: path.join(root, 'second') }]));
  assert.equal(await fs.readFile(path.join(root, 'target'), 'utf8'), 'original');
});

test('连续健康检查失败才恢复，达到重启上限后停止自动恢复', async t => {
  const { config } = await fixture(t, { failureThreshold: 2, maxRestarts: 1 });
  const windows = fakeWindows(); const root = config.settings.workPath;
  await config.setProperties({ 'rpa.token': 'token' }); await fs.writeFile(path.join(root, 'startup.bat'), '');
  const runtime = new Runtime(config, { async request() { throw new Error('unavailable'); } }, windows, new Logger(root));
  runtime.desired = true; runtime.setStatus('New');
  await runtime.health(); assert.equal(windows.starts, 0);
  await runtime.health(); assert.equal(windows.starts, 1); assert.equal(runtime.restarts, 1);
  await runtime.health(); await runtime.health(); assert.equal(runtime.desired, false); assert.equal(windows.starts, 1);
  await runtime.logger.queue;
});

test('远程指令拒绝目录外文件和任意命令，清理数据库仅作用于 db 文件', async t => {
  const { config, userData } = await fixture(t); const root = config.settings.workPath;
  const windows = fakeWindows(); const service = await new RuntimeApp({ config, userData, version: '1.0.0', windows, desktop: desktop() }).init({ timers: false, autoConnect: false });
  service.authenticated = true;
  await fs.mkdir(path.join(root, 'db/sub'), { recursive: true }); await fs.writeFile(path.join(root, 'db/data.db'), 'db'); await fs.writeFile(path.join(root, 'keep.txt'), 'keep');
  await service.remote('cleandb');
  await assert.rejects(fs.access(path.join(root, 'db/data.db'))); await fs.access(path.join(root, 'keep.txt')); await fs.access(path.join(root, 'db/sub'));
  await assert.rejects(service.remote('file=../outside.log'), /超出/);
  await assert.rejects(service.remote('powershell=anything'), /不支持/);
  await service.logger.queue;
});

test('本机重置清空四个目录，删除子目录及链接并保留链接目标', async t => {
  const { config, userData, directory, beforeCleanup } = await fixture(t);
  const root = config.settings.workPath;
  const windows = fakeWindows();
  const service = await new RuntimeApp({ config, userData, version: 'test', windows, desktop: desktop(), api: { async request() { throw Error('offline'); } } }).init({ timers: false, autoConnect: false });
  beforeCleanup.push(() => service.logger.queue);
  service.authenticated = true;
  service.runtime.desired = true;
  for (const name of ['db', 'cache', 'file', 'logs']) {
    await fs.mkdir(path.join(root, name, 'nested'), { recursive: true });
    await fs.writeFile(path.join(root, name, 'nested', 'data.txt'), 'data');
  }
  const outside = path.join(directory, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'keep.txt'), 'outside');
  await fs.symlink(outside, path.join(root, 'cache', 'linked'), 'junction');
  await fs.writeFile(path.join(root, 'keep.txt'), 'keep');
  const stop = windows.stop;
  windows.stop = async () => { throw Error('模拟停止失败'); };
  await assert.rejects(service.control('resetEnvironment'), /停止失败/);
  await fs.access(path.join(root, 'db', 'nested', 'data.txt'));
  windows.stop = stop;
  await service.control('resetEnvironment');
  assert.equal(windows.stops, 1);
  assert.equal(windows.starts, 0);
  assert.equal(service.runtime.desired, false);
  for (const name of ['db', 'cache', 'file', 'logs']) assert.deepEqual(await fs.readdir(path.join(root, name)), []);
  assert.equal(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8'), 'outside');
  assert.equal(await fs.readFile(path.join(root, 'keep.txt'), 'utf8'), 'keep');
});

test('版本配置写入失败时回滚已替换的文件', async t => {
  const { config } = await fixture(t); const root = config.settings.workPath;
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'old.jar'), 'original'); await fs.writeFile(path.join(root, 'new.jar'), 'replacement');
  const updater = new Updater(config, null, null, '1.0.0', () => {}, async () => {});
  await assert.rejects(updater.swap([{ from: path.join(root, 'new.jar'), to: path.join(root, 'old.jar') }], async () => { throw new Error('disk full'); }), /disk full/);
  assert.equal(await fs.readFile(path.join(root, 'old.jar'), 'utf8'), 'original');
});

test('平台切换等待启动就绪，启动超时会停止本次进程', async t => {
  const { config } = await fixture(t);
  await fs.mkdir(config.settings.workPath, { recursive: true });
  await fs.writeFile(path.join(config.settings.workPath, 'startup.bat'), 'test');
  await config.setProperties({ 'rpa.token': 'test-token' });
  const logger = new Logger(config.settings.workPath), windows = fakeWindows();
  let probes = 0, ready = true;
  const runtime = new Runtime(config, { async request() {
    if (ready && ++probes >= 3) return 0;
    throw Error('not ready');
  } }, windows, logger);
  await runtime.start({ waitForReady: true, readyTimeoutMs: 1000, readyPollMs: 1 });
  assert.equal(runtime.status, 'Runnable'); assert.equal(windows.starts, 1);
  ready = false;
  await assert.rejects(runtime.start({ waitForReady: true, readyTimeoutMs: 5, readyPollMs: 1 }), /启动超时/);
  assert.equal(windows.stops, 1); assert.equal(runtime.desired, false); assert.equal(runtime.status, 'Closed');
  await logger.queue;
});

test('机器人仍响应时不能虚报停机或继续安装', async t => {
  const { config } = await fixture(t);
  const logger = new Logger(config.settings.workPath);
  const runtime = new Runtime(config, { async request() { return 0; } }, fakeWindows(), logger);
  runtime.desired = true; runtime.setStatus('Runnable');
  await assert.rejects(runtime.stop(), /仍在运行/);
  assert.equal(runtime.desired, true); assert.equal(runtime.status, 'Runnable');
  await logger.queue;
});

test('自身更新脚本引用带单引号的路径且不执行旧 C# 客户端', async () => {
  const { updateScript } = require('../src/self-update');
  const script = updateScript({ pid: 12345, installer: "C:\\test's folder\\rpa-runtime-1.1.0-setup.exe", executable: 'C:\\Apps\\rpa-runtime.exe', errorFile: 'C:\\Apps\\update-error.log' });
  assert.match(script, /test''s folder/); assert.match(script, /WaitForExit\(120000\)/); assert.match(script, /-Wait -PassThru/);
  assert.ok(!script.includes('rpa-client.exe'));
});
