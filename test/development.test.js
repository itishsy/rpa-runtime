'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { RuntimeApp } = require('../src/runtime-app');
const { fixture, desktop, fakeWindows } = require('./helpers');
async function setup(t) {
  const data = await fixture(t);
  const service = await new RuntimeApp({ ...data, windows: fakeWindows(), desktop: desktop(), api: { async request() { throw Error('offline'); } }, version: 'test' }).init({ timers: false, autoConnect: false });
  data.beforeCleanup.push(() => service.logger.queue);
  return { ...data, service };
}
test('旧直连配置升级为开发模式，生产模式要求机器码', async t => {
  const { config } = await fixture(t, {
    executionMode: 'debug', machineCode: '', debugDatabaseUrl: 'jdbc:mysql://localhost/rpa_dev', debugDatabaseUsername: 'dev'
  });
  assert.equal(config.settings.executionMode, 'development');
  await assert.rejects(config.save({ executionMode: 'production' }), /必须设置机器码/);
  await config.save({ executionMode: 'production', machineCode: 'test-device' });
  await config.syncRuntime();
  assert.equal(config.get('developer.auto.task'), 'on');
  assert.equal(config.get('developer.auto.sync'), 'on');
});
test('开发数据库写入执行器配置，密码加密保存并不进入界面快照，生产模式移除直连', async t => {
  const { service, config } = await setup(t);
  const password = ' Db\\secret中文 ';
  await service.saveSettings({ executionMode: 'development', debugDatabaseUrl: 'jdbc:mysql://127.0.0.1:3306/rpa_dev?serverTimezone=Asia/Shanghai', debugDatabaseUsername: 'dev', debugDatabasePassword: password });
  assert.equal(config.get('developer.mysql.activated'), 'on');
  assert.equal(config.get('rpa.execution-mode'), 'development');
  assert.equal(config.get('developer.ukey.enabled'), 'false');
  await service.saveSettings({ debugMountUkey: true });
  assert.equal(config.get('developer.ukey.enabled'), 'true');
  assert.match(await fs.readFile(config.propertiesFile, 'utf8'), /^developer\.mysql\.activated=on\r?$/m);
  assert.equal(config.settings.debugDatabaseEnabled, true);
  // A saved configuration from the old UI must work without its extra toggle.
  await config.save({ debugDatabaseEnabled: false }); await config.syncRuntime();
  assert.equal(config.get('developer.mysql.activated'), 'on');
  assert.equal(config.get('mapper.identity'), 'JDBC');
  assert.equal(config.get('developer.auto.task'), 'off'); assert.equal(config.get('developer.auto.sync'), 'off'); assert.equal(config.get('developer.auto.shutdown'), 'off');
  assert.match(config.get('developer.mysql.password'), /^\\u0020Db\\\\secret/);
  assert.ok(!(await fs.readFile(config.file, 'utf8')).includes('secret'));
  assert.equal(service.snapshot().settings.debugDatabaseHasPassword, true);
  assert.equal(service.snapshot().settings.debugDatabasePasswordEncrypted, undefined);
  assert.ok(!JSON.stringify(service.snapshot()).includes(config.settings.debugDatabasePasswordEncrypted));
  const encrypted = config.settings.debugDatabasePasswordEncrypted;
  await service.saveSettings({ debugDatabasePassword: '' }); assert.equal(config.settings.debugDatabasePasswordEncrypted, encrypted);
  await service.saveSettings({ executionMode: 'production' });
  assert.equal(config.get('developer.mysql.activated'), 'off'); assert.equal(config.get('developer.mysql.password'), ''); assert.equal(config.get('developer.mysql.url'), '');
  assert.equal(config.get('developer.ukey.enabled'), 'false');
  assert.equal(config.get('mapper.identity'), 'SELECT last_insert_rowid()');
  await service.saveSettings({ executionMode: 'development' }); assert.equal(config.settings.debugDatabasePasswordEncrypted, encrypted); assert.equal(config.get('developer.mysql.activated'), 'on');
  await service.saveSettings({ clearDebugDatabasePassword: true }); assert.equal(config.settings.debugDatabasePasswordEncrypted, '');
});
test('运行中或端口仍响应时禁止切换数据库；校验连接且加密不可用不保存密码', async t => {
  const { service, config } = await setup(t);
  service.runtime.setStatus('Runnable');
  await assert.rejects(service.saveSettings({ debugMountUkey: true }), /停止机器人/);
  await assert.rejects(service.saveSettings({ executionMode: 'development' }), /停止机器人/);
  service.runtime.setStatus('Closed'); service.runtime.probe = async () => 0;
  await assert.rejects(service.saveSettings({ executionMode: 'development' }), /仍在运行/);
  service.runtime.probe = async () => { throw Error('offline'); };
  await assert.rejects(service.saveSettings({ executionMode: 'development', debugDatabaseEnabled: true }), /数据库地址和账号/);
  await assert.rejects(service.saveSettings({ debugDatabaseUrl: 'jdbc:mysql://name:password@127.0.0.1/db' }), /单独填写/);
  config.safeStorage = { isEncryptionAvailable: () => false };
  await assert.rejects(service.saveSettings({ debugDatabasePassword: 'must-not-save' }), /加密不可用/);
  assert.equal(config.settings.debugDatabasePasswordEncrypted, '');
});
