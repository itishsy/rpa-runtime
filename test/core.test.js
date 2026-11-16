'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseProperties } = require('../src/config');
const { inside, safePath, cleanup, Logger } = require('../src/files');
const { Api, unwrap } = require('../src/api');
const { Windows } = require('../src/windows');
const { fixture, server } = require('./helpers');

test('兼容 properties 中的 Windows 路径、等号和现有自定义项，并串行保存', async t => {
  const { config } = await fixture(t);
  assert.equal(parseProperties('# ignored\nrpa.token=a=b=c\npath=D:\\\\rpa\n')['rpa.token'], 'a=b=c');
  await config.setProperties({ custom: 'keep', 'rpa.token': 'a=b=c' });
  await Promise.all([config.setProperties({ one: '1' }), config.setProperties({ two: '2' })]);
  await config.syncRuntime();
  await config.reload();
  assert.equal(config.get('custom'), 'keep'); assert.equal(config.get('one'), '1'); assert.equal(config.get('two'), '2');
  assert.equal(config.token, 'a=b=c');
  await assert.rejects(config.setProperties({ bad: 'a\nb' }), /换行/);
  await assert.rejects(config.save({ port: 80 }), /端口/);
  await assert.rejects(config.save({ workPath: path.parse(config.settings.workPath).root }), /独立工作文件夹/);
});

test('文件访问拒绝路径逃逸及目录联接', async t => {
  const { config, directory } = await fixture(t);
  const root = config.settings.workPath;
  for (const bad of ['../out.log', '..\\out.log', '/etc/passwd', 'C:\\Windows\\a.log', 'a/../../outside', '.']) assert.throws(() => inside(root, bad));
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(path.join(directory, 'outside'));
  await fs.symlink(path.join(directory, 'outside'), path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(safePath(root, 'link/a.log'), /链接|联接/);
});

test('接口兼容包装数据和本地原始状态，登录参数正确编码', async t => {
  const remote = await server(t, (call, _res, json) => {
    if (call.url.pathname === '/oauth/token') { assert.equal(call.url.searchParams.get('password'), 'p&= word'); json({}); }
    else json(1);
  });
  const { config } = await fixture(t, { server: remote.base });
  const api = new Api(config);
  await api.request('/oauth/token', { anonymous: true, query: { password: 'p&= word' } });
  assert.equal(await api.request('/status'), 1);
  assert.equal(unwrap('0'), 0); assert.equal(unwrap('"ready"'), 'ready'); assert.equal(unwrap(''), '');
  assert.throws(() => unwrap('{"code":500,"message":"failed"}'), /failed/);
});

test('下载校验、原子落盘，OSS 下载不会泄漏令牌', async t => {
  const content = Buffer.from('valid package');
  const external = await server(t, (call, res) => { assert.equal(call.headers.authorization, undefined); res.end(content); });
  const own = await server(t, (_call, res) => { res.end(content); });
  const { config } = await fixture(t, { server: own.base });
  await config.setProperties({ 'rpa.token': 'sensitive-token' });
  config.serviceToken = 'management-token';
  const api = new Api(config); const target = path.join(config.settings.workPath, 'upgrade', 'test.jar');
  await api.download(external.base + '/file?OSSAccessKeyId=signed', target, { sha256: crypto.createHash('sha256').update(content).digest('hex') });
  assert.deepEqual(await fs.readFile(target), content);
  await assert.rejects(api.download(external.base + '/file', target, { sha256: 'bad' }), /SHA-256/);
  assert.equal(await fs.readFile(target, 'utf8'), 'valid package');
  await assert.rejects(fs.access(target + '.download'));
});

test('401 清除认证时只触发一次回调，连接错误不包含请求密码', async t => {
  const remote = await server(t, (_call, _res, json) => json(null, 401));
  const { config } = await fixture(t, { server: remote.base });
  const api = new Api(config); let revoked = 0; api.onUnauthorized = async () => { revoked++; };
  await assert.rejects(api.request('/robot/client/check'), /登录/); assert.equal(revoked, 1);
});

test('仅识别工作目录内的机器人、浏览器及其子进程', async t => {
  const { config } = await fixture(t);
  const windows = new Windows(config); const root = config.settings.workPath;
  const list = windows.owned([
    { ProcessId: 100, Name: 'java.exe', ExecutablePath: root + '\\bin\\java.exe' },
    { ProcessId: 101, ParentProcessId: 100, Name: 'chrome.exe', ExecutablePath: 'C:\\Chrome\\chrome.exe' },
    { ProcessId: 102, Name: 'java.exe', ExecutablePath: 'C:\\OtherApp\\java.exe' },
    { ProcessId: 103, Name: 'chrome.exe', ExecutablePath: 'C:\\Chrome\\chrome.exe' },
    { ProcessId: process.pid, Name: 'rpa-runtime.exe', ExecutablePath: root + '\\rpa-runtime.exe' }
  ]);
  assert.deepEqual(list.map(item => item.ProcessId), [100, 101]);
});

test('停止执行器时保留浏览器及驱动，即使它们属于执行器进程树', async t => {
  const { config } = await fixture(t);
  const windows = new Windows(config);
  const root = config.settings.workPath;
  windows.launchPid = 100;
  windows.inventory = async () => [
    { ProcessId: 100, Name: 'cmd.exe', CommandLine: `cmd /c "${root}\\startup.bat"` },
    { ProcessId: 101, ParentProcessId: 100, Name: 'java.exe', ExecutablePath: `${root}\\bin\\java.exe`, CommandLine: 'java -jar rpa-robot-0.0.1.jar' },
    { ProcessId: 102, ParentProcessId: 101, Name: 'chromedriver.exe' },
    { ProcessId: 103, ParentProcessId: 102, Name: 'chrome.exe', ExecutablePath: `${root}\\browser\\chrome.exe` },
    { ProcessId: 104, ParentProcessId: 101, Name: 'msedge.exe' },
    { ProcessId: 105, Name: 'firefox.exe', CommandLine: `firefox -profile "${root}\\profile"` },
    { ProcessId: 106, Name: 'java.exe', ExecutablePath: `${root}\\bin\\java.exe`, CommandLine: 'java -jar other.jar' }
  ];
  let killed;
  windows.kill = async (pids, options) => { killed = { pids, options }; };
  await windows.stop();
  assert.deepEqual(killed, { pids: [100, 101], options: { executorOnly: true } });
  assert.equal(windows.launchPid, null);
  await windows.clearBrowsers();
  assert.deepEqual(killed.pids, [102, 103, 105]);
});

test('清理保留新文件与 robot.log、跳过链接，每天归档一次', async t => {
  const { config } = await fixture(t); const root = config.settings.workPath;
  for (const dir of ['logs', 'cache/webDriver', 'file', 'upgrade']) await fs.mkdir(path.join(root, dir), { recursive: true });
  const oldDate = new Date(Date.now() - 70 * 86400000);
  for (const name of ['logs/old.log', 'logs/robot.log', 'cache/webDriver/old.bin', 'file/keep.txt', 'logs/runtime.log']) {
    const file = path.join(root, name); await fs.writeFile(file, name);
    if (!name.includes('keep') && name !== 'logs/runtime.log') await fs.utimes(file, oldDate, oldDate);
  }
  assert.equal(await cleanup(root), 2);
  await fs.access(path.join(root, 'logs/robot.log')); await fs.access(path.join(root, 'file/keep.txt'));
  assert.equal(await cleanup(root), 0);
});

test('日志脱敏且快照不写入密码查询参数', async t => {
  const { config } = await fixture(t); const logger = new Logger(config.settings.workPath);
  logger.info('url?password=secret&client_secret=123 Bearer abc'); await logger.queue;
  const log = await fs.readFile(path.join(config.settings.workPath, 'logs/runtime.log'), 'utf8');
  assert.ok(!log.includes('secret&')); assert.ok(!log.includes('Bearer abc'));
});

test('调试配置持续关闭自动拉取任务，恢复生产后重新开启且保留其他配置', async t=>{
 const {config}=await fixture(t);await config.setProperties({custom:'keep'});await config.save({executionMode:'debug'});await config.syncRuntime();assert.equal(config.get('rpa.execution-mode'),'debug');assert.equal(config.get('developer.auto.task'),'off');assert.equal(config.get('developer.auto.sync'),'off');
 await config.save({autoUpdate:false});await config.syncRuntime();assert.equal(config.get('developer.auto.task'),'off');assert.equal(config.get('custom'),'keep');
 await config.save({executionMode:'production'});await config.syncRuntime();assert.equal(config.get('rpa.execution-mode'),'production');assert.equal(config.get('developer.auto.task'),'on');
})
