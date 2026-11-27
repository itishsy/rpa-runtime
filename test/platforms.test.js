'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createDecipheriv } = require('node:crypto');
const { PlatformService } = require('../src/platform-service');
const { RuntimeApp } = require('../src/runtime-app');
const { Config } = require('../src/config');
const { fixture, server, fakeWindows, desktop, fakeSafeStorage } = require('./helpers');

async function platformFixture(t, { installed = true } = {}) {
  const tokens = new Map(); let sequence = 0;
  const rejected = new Set(); const invalidDevices = new Set();
  const remote = await server(t, (call, res, json) => {
    if (call.url.pathname === '/api/oauth/token') {
      const username = call.url.searchParams.get('username');
      assert.equal(call.url.searchParams.get('client_id'), 'rpa');
      const cipher = createDecipheriv('aes-128-ecb', Buffer.from('1a2C9b8gh5ltvt0m'), null);
      const password = Buffer.concat([cipher.update(Buffer.from(call.url.searchParams.get('password'), 'base64')), cipher.final()]).toString();
      assert.equal(password, `${username}-password`);
      if (rejected.has(username)) return json(null, 401);
      const token = `private-token-${username}-${++sequence}`; tokens.set(token, username);
      return res.end(JSON.stringify({ access_token: token, expires_in: 3600, custId: username, custName: `${username} 客户` }));
    }
    if (call.url.pathname === '/api/oauth/check_token') {
      const data = new URLSearchParams(call.body.toString());
      const username = tokens.get(data.get('token'));
      if (!username || rejected.has(username)) return json(null, 401);
      return res.end(JSON.stringify({ active: true, exp: Math.floor(Date.now() / 1000) + 3600 }));
    }
    const username = tokens.get(String(call.headers.authorization || '').replace('Bearer ', ''));
    if (!username || rejected.has(username)) return json(null, 401);
    if (call.url.pathname === '/api/robot/client/check') return json(invalidDevices.has(username) ? 0 : 1);
    if (call.url.pathname === '/api/robot/client/heartbeat') return json('0');
    if (call.url.pathname.includes('/api/robot/client/latest/')) return json(null, 404);
    return json(null, 404);
  });
  const context = await fixture(t, { server: remote.base + '/api', port: remote.port });
  if (installed) {
    await fs.mkdir(path.join(context.config.settings.workPath, 'bin'), { recursive: true });
    for (const file of ['startup.bat', 'bin/java.exe', 'rpa-robot-0.0.1.jar']) await fs.writeFile(path.join(context.config.settings.workPath, file), 'fixture');
  }
  const windows = fakeWindows();
  const local = { alive: false, status: 0, failStart: false, failStop: false };
  windows.start = async () => { windows.starts++; if (local.failStart) { local.failStart = false; throw new Error('模拟新平台启动失败'); } local.alive = true; };
  windows.stop = async () => { windows.stops++; if (local.failStop) throw new Error('模拟停止失败'); local.alive = false; };
  const service = await new RuntimeApp({ ...context, version: '1.0.0', windows, desktop: desktop() }).init({ timers: false, autoConnect: false });
  tokens.set('management-secret', 'management');
  await service.serviceSession.set('management-secret', 'management'); service.serviceAuthenticated = true;
  const request = service.api.request.bind(service.api);
  service.api.request = (endpoint, options) => options?.local ? (local.alive ? Promise.resolve(local.status) : Promise.reject(new Error('服务未运行'))) : request(endpoint, options);
  context.beforeCleanup.push(async () => { await service.logger.queue; await service.platforms.queue; });
  const accounts = ['alpha', 'beta'].map(username => ({ name: `${username} 平台`, url: remote.base + '/api', username, password: `${username}-password` }));
  return { ...context, remote, service, windows, local, accounts, rejected, invalidDevices, tokens };
}

test('Agent 远程管理复用真实平台认证、空闲校验和确认启停逻辑', async t => {
  const { service, local, windows, accounts, tokens } = await platformFixture(t);
  const { platforms } = await service.savePlatforms(accounts);
  const machineCode = service.config.settings.machineCode || '';
  const manage = (requestId, action, platformId) => service.agentControl.manage({ requestId, machineCode, action, ...(platformId ? { platformId } : {}) });
  const first = await manage('first', 'switch', platforms[0].id);
  assert.equal(first.platformId, platforms[0].id);
  assert.equal(first.status, 'Runnable');
  assert.equal(tokens.get(service.config.token), 'alpha');
  local.status = 1;
  await assert.rejects(manage('busy-switch', 'switch', platforms[1].id), /不空闲/);
  assert.equal(service.config.settings.activePlatformId, platforms[0].id);
  const stopped = await manage('stop', 'stop');
  assert.equal(stopped.status, 'Closed');
  assert.equal(local.alive, false);
  local.status = 0;
  const started = await manage('start', 'start');
  assert.equal(started.status, 'Runnable');
  assert.equal(local.alive, true);
  const starts = windows.starts;
  await manage('start', 'start');
  assert.equal(windows.starts, starts);
  const switched = await manage('second', 'switch', platforms[1].id);
  assert.equal(switched.platformId, platforms[1].id);
  assert.equal(switched.status, 'Runnable');
  assert.equal(tokens.get(service.config.token), 'beta');
});

test('同一 URL 维护多个账号；保存自动登录，凭据加密且快照不包含秘密', async t => {
  const { service, userData, accounts } = await platformFixture(t);
  const result = await service.savePlatforms(accounts);
  assert.equal(result.platforms.length, 2); assert.ok(result.platforms.every(item => item.status === '已登录'));
  assert.notEqual(result.platforms[0].id, result.platforms[1].id);
  assert.equal(service.authenticated, false); assert.equal(service.config.token, '');
  const file = await fs.readFile(path.join(userData, 'platform-accounts.json'), 'utf8');
  for (const text of [file, JSON.stringify(service.snapshot()), JSON.stringify(result)]) {
    assert.ok(!text.includes('alpha-password')); assert.ok(!text.includes('private-token-'));
  }
  assert.ok(JSON.parse(file).every(item => item.passwordEncrypted && item.tokenEncrypted));
});

test('多账号切换更新 Token、客户、平台标识，心跳和运行状态始终归属当前账号', async t => {
  const { service, windows, local, accounts, remote, tokens } = await platformFixture(t);
  const { platforms } = await service.savePlatforms(accounts);
  await service.switchPlatform(platforms[0].id); await service.healthTick();
  assert.equal(service.runtime.status, 'Runnable'); assert.equal(windows.starts, 1);
  const alphaToken = service.config.token;
  assert.equal(tokens.get(alphaToken), 'alpha');
  assert.equal(service.snapshot().currentPlatform.username, 'alpha');
  assert.equal(service.config.get('custId'), 'alpha');
  await service.switchPlatform(platforms[1].id); await service.healthTick();
  assert.equal(windows.stops, 1); assert.equal(windows.starts, 2); assert.equal(tokens.get(service.config.token), 'beta');
  assert.equal(service.config.get('rpa.runtime-platform-id'), platforms[1].id);
  assert.equal(service.config.get('rpa.ide-platform-username'), 'beta'); assert.equal(service.config.get('custId'), 'beta');
  assert.notEqual(service.config.token, alphaToken);
  const heartbeat = remote.requests.filter(item => item.url.pathname.endsWith('/heartbeat')).at(-1);
  assert.equal(heartbeat.headers.authorization, 'Bearer management-secret');
  assert.equal(service.config.serviceToken, 'management-secret');
  const snapshot = service.snapshot();
  assert.equal(snapshot.platforms.filter(item => item.current).length, 1);
  assert.equal(snapshot.platforms[0].runtimeStatus, 'Inactive'); assert.equal(snapshot.platforms[1].runtimeStatus, 'Runnable');
  local.status = 1; await service.healthTick(); assert.equal(service.snapshot().platforms[1].runtimeStatus, 'Running');
  assert.equal(service.snapshot().platforms[0].runtimeStatus, 'Inactive');
});

test('运行任务以及临停前发现任务启动时均拒绝切换，保留原配置', async t => {
  const { service, local, accounts, windows, remote } = await platformFixture(t);
  const { platforms } = await service.savePlatforms(accounts);
  await service.switchPlatform(platforms[0].id); await service.healthTick();
  const original = service.config.token;
  service.runtime.setStatus('Running');
  const before = remote.requests.length;
  await assert.rejects(service.switchPlatform(platforms[1].id), /暂时不能切换/);
  assert.equal(remote.requests.length, before);
  service.runtime.setStatus('Runnable'); local.status = 1;
  await assert.rejects(service.switchPlatform(platforms[1].id), /不空闲/);
  assert.equal(service.config.token, original); assert.equal(windows.stops, 0);
});

test('目标账号登录失败不停止原机器人；平台切换不请求客户端设备认证', async t => {
  const { service, accounts, windows, rejected, invalidDevices, remote } = await platformFixture(t);
  const { platforms } = await service.savePlatforms(accounts);
  await service.switchPlatform(platforms[0].id); await service.healthTick();
  const token = service.config.token;
  rejected.add('beta'); await assert.rejects(service.switchPlatform(platforms[1].id), /认证失败/);
  assert.equal(windows.stops, 0); assert.equal(service.config.token, token);
  rejected.clear(); invalidDevices.add('beta');
  await service.switchPlatform(platforms[1].id);
  assert.equal(windows.stops, 1); assert.equal(service.snapshot().currentPlatform.username, 'beta');
  assert.ok(!remote.requests.some(item => item.url.pathname.endsWith('/robot/client/check')));
});

test('开发模式切换云账号保留数据库及UKey配置，服务就绪后才完成', async t => {
  const { service, accounts } = await platformFixture(t);
  await service.saveSettings({ executionMode: 'development', debugDatabaseUrl: 'jdbc:mysql://db.example:13306/rpa_robot_uat', debugDatabaseUsername: 'dev-user', debugDatabasePassword: 'dev-password', debugMountUkey: true });
  const { platforms } = await service.savePlatforms(accounts);
  for (const platform of platforms) {
    await service.switchPlatform(platform.id);
    assert.equal(service.runtime.status, 'Runnable');
    assert.equal(service.config.get('developer.mysql.activated'), 'on');
    assert.equal(service.config.get('developer.mysql.url'), 'jdbc:mysql://db.example:13306/rpa_robot_uat');
    assert.equal(service.config.get('developer.mysql.username'), 'dev-user');
    assert.equal(service.config.get('developer.mysql.password'), 'dev-password');
    assert.equal(service.config.get('developer.ukey.enabled'), 'true');
  }
});

test('停止失败保留原账号；新账号启动失败恢复原配置并重启原机器人', async t => {
  const { service, accounts, local, windows } = await platformFixture(t);
  const { platforms } = await service.savePlatforms(accounts);
  await service.switchPlatform(platforms[0].id); await service.healthTick();
  const token = service.config.token;
  local.failStop = true; await assert.rejects(service.switchPlatform(platforms[1].id), /停止失败/);
  assert.equal(service.config.token, token); assert.equal(service.snapshot().currentPlatform.username, 'alpha');
  local.failStop = false; local.failStart = true;
  await assert.rejects(service.switchPlatform(platforms[1].id), /新平台启动失败/);
  assert.equal(service.config.token, token); assert.equal(service.config.get('custId'), 'alpha');
  assert.equal(service.config.settings.activePlatformId, platforms[0].id);
  assert.equal(local.alive, true); assert.equal(windows.starts, 3);
});

test('运行中登录或编辑其他账号不会改变当前 Token，当前账号凭据和删除受保护', async t => {
  const { service, accounts, local } = await platformFixture(t);
  const { platforms } = await service.savePlatforms(accounts);
  await service.switchPlatform(platforms[0].id); await service.healthTick();
  const token = service.config.token;
  local.status = 1; await service.healthTick();
  await service.loginPlatform(platforms[1].id); assert.equal(service.config.token, token);
  await service.savePlatforms(platforms.map(item => ({ ...item, name: item.username === 'beta' ? '新的备用平台' : item.name })));
  assert.equal(service.config.token, token); assert.equal(service.runtime.status, 'Running');
  await assert.rejects(service.removePlatform(platforms[0].id), /先停止机器人/);
  await assert.rejects(service.savePlatforms(service.platforms.list().map(item => ({ ...item, password: item.current || item.id === platforms[0].id ? 'changed' : '' }))), /先停止机器人/);
});

test('保留空密码和账号 ID，验证重复项；注销保留账号并清除活动凭证', async t => {
  const { service, accounts } = await platformFixture(t);
  const { platforms } = await service.savePlatforms(accounts);
  const password = service.platforms.get(platforms[1].id).passwordEncrypted;
  await service.savePlatforms(platforms.map(item => ({ ...item, password: '' })));
  assert.equal(service.platforms.get(platforms[1].id).passwordEncrypted, password);
  await assert.rejects(service.savePlatforms([...platforms, { ...accounts[0], name: '重复账号' }]), /账号不能为空或重复/);
  await assert.rejects(service.savePlatforms([...platforms, { ...accounts[0], username: 'other' }]), /平台名称/);
  assert.equal(service.platforms.list().length, 2);
  await service.switchPlatform(platforms[0].id); await service.healthTick(); await service.logout();
  assert.equal(service.config.settings.activePlatformId, ''); assert.equal(service.authenticated, false); assert.equal(service.config.token, '');
  assert.equal(service.platforms.list().length, 2); assert.equal(service.platforms.list()[0].hasPassword, true);
});

test('账号与当前选择重启后恢复；删除不活动账号持久化', async t => {
  const { service, config, userData, windows, local, accounts } = await platformFixture(t);
  const { platforms } = await service.savePlatforms(accounts);
  await service.switchPlatform(platforms[1].id); await service.healthTick();
  await service.removePlatform(platforms[0].id);
  await service.shutdown(); assert.equal(local.alive, false);
  const restoredConfig = await new Config(userData, config.legacyRoot).init();
  const restored = await new RuntimeApp({ userData, config: restoredConfig, version: '1.0.0', windows, desktop: desktop() }).init({ timers: false, autoConnect: false });
  const original = restored.api.request.bind(restored.api);
  restored.api.request = (endpoint, options) => options?.local ? (local.alive ? Promise.resolve(0) : Promise.reject(new Error('closed'))) : original(endpoint, options);
  await restored.resume(); assert.equal(restored.authenticated, true); assert.equal(restored.snapshot().currentPlatform.username, 'beta');
  assert.equal(restored.snapshot().platforms.length, 1); await restored.logger.queue;
});

test('服务端 Token 失效不清除或停止执行器平台账号', async t => {
  const { service, accounts, rejected, local } = await platformFixture(t);
  const { platforms } = await service.savePlatforms(accounts);
  await service.switchPlatform(platforms[0].id); await service.healthTick();
  const executorToken = service.config.executorToken;
  rejected.add('management'); await assert.rejects(service.healthTick(), /登录/);
  assert.equal(service.authenticated, true); assert.equal(service.serviceAuthenticated, false);
  assert.equal(service.config.executorToken, executorToken); assert.equal(service.config.serviceToken, '');
  assert.equal(local.alive, true);
  assert.equal(service.platforms.list()[0].status, '已登录'); assert.equal(service.platforms.list()[1].status, '已登录');
  local.alive = true; local.status = 1; await service.refreshPlatformStatus();
  assert.equal(service.snapshot().platforms[0].runtimeStatus, 'Running');
  await service.control('stop');
  assert.equal(service.runtime.status, 'Closed'); assert.equal(service.serviceAuthenticated, false);
});

test('系统加密不可用时不落盘任何新密码', async t => {
  const { userData } = await fixture(t);
  const service = await new PlatformService({ userData, safeStorage: { ...fakeSafeStorage, isEncryptionAvailable: () => false } }).init();
  await assert.rejects(service.save([{ name: 'test', url: 'https://example.com/api', username: 'tester', password: 'secret' }]), /加密不可用/);
  assert.equal(service.list().length, 0); await assert.rejects(fs.access(service.file));
});


test('服务方式保存和恢复，SaaS 默认云地址，独立部署地址必填', async t => {
  const { userData } = await fixture(t);
  const service = await new PlatformService({ userData, safeStorage: fakeSafeStorage }).init();
  await service.save([{ name: '云服务', username: 'cloud', deploymentType: 'saas', url: '' }], { login: false });
  assert.equal(service.list()[0].url, 'https://rpa.seebon.com/api');
  assert.equal(service.list()[0].deploymentType, 'saas');
  await assert.rejects(service.save([{ name: '独立', username: 'private', deploymentType: 'standalone', url: ' ' }], { login: false }), /独立部署必须填写/);
  await assert.rejects(service.save([{ name: '无效', username: 'invalid', deploymentType: 'unknown', url: 'https://example.com/api' }], { login: false }), /服务方式/);
  await service.save([...service.list(), { name: '独立', username: 'private', deploymentType: 'standalone', url: 'https://private.example.com/api' }], { login: false });
  const restored = await new PlatformService({ userData, safeStorage: fakeSafeStorage }).init();
  assert.deepEqual(restored.list().map(item => item.deploymentType), ['saas', 'standalone']);
  const legacy = JSON.parse(await fs.readFile(service.file, 'utf8'));
  legacy.forEach(item => delete item.deploymentType);
  await fs.writeFile(service.file, JSON.stringify(legacy));
  const migrated = await new PlatformService({ userData, safeStorage: fakeSafeStorage }).init();
  assert.deepEqual(migrated.list().map(item => item.deploymentType), ['saas', 'standalone']);
  assert.equal(migrated.list()[1].url, 'https://private.example.com/api');
});
