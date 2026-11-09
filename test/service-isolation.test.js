'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Config } = require('../src/config');
const { Api } = require('../src/api');
const { RuntimeApp } = require('../src/runtime-app');
const { fixture, server, fakeWindows, desktop } = require('./helpers');

async function management(t) {
  return server(t, (call, res, json) => {
    if (call.url.pathname.endsWith('/oauth/token')) return res.end(JSON.stringify({ access_token: 'management-private-token' }));
    assert.equal(call.headers.authorization, 'Bearer management-private-token');
    return json(call.url.pathname.endsWith('/check') ? 1 : '0');
  });
}

test('运行中修改管理服务端地址，不改变执行器地址、Token、选中账号或进程', async t => {
  const control = await management(t);
  const replacement = await server(t, (call, _res, json) => { assert.equal(call.headers.authorization, undefined); json('0'); });
  const context = await fixture(t, { server: control.base + '/api', port: control.port });
  await context.config.setProperties({ 'rpa.server': 'https://business.example/api', 'rpa.token': 'business-private-token', 'rpa.runtime-platform-username': 'business' });
  const windows = fakeWindows();
  const service = await new RuntimeApp({ ...context, version: '1.1.1', windows, desktop: desktop() }).init({ timers: false, autoConnect: false });
  context.beforeCleanup.push(() => service.logger.queue);
  service.authenticated = true; service.runtime.desired = true; service.runtime.setStatus('Running');
  const selected = service.config.settings.activePlatformId;
  await service.login({ username: 'management', password: 'management-password' });
  assert.equal(service.config.executorToken, 'business-private-token');
  await service.saveSettings({ server: replacement.base + '/api' });
  assert.equal(service.config.get('rpa.server'), 'https://business.example/api');
  assert.equal(service.config.executorToken, 'business-private-token');
  assert.equal(service.config.settings.activePlatformId, selected); assert.equal(service.authenticated, true);
  assert.equal(service.runtime.status, 'Running'); assert.equal(windows.stops, 0);
  assert.equal(service.serviceAuthenticated, false); assert.equal(service.config.serviceToken, '');
  await service.api.request('/probe'); assert.equal(replacement.requests.length, 1);
});

test('退出或恢复客户端服务端登录，不改写或停止执行器平台', async t => {
  const control = await management(t);
  const context = await fixture(t, { server: control.base + '/api', port: control.port });
  await context.config.setProperties({ 'rpa.server': 'https://business.example/api', 'rpa.token': 'business-private-token' });
  const windows = fakeWindows();
  const service = await new RuntimeApp({ ...context, version: '1.1.1', windows, desktop: desktop() }).init({ timers: false, autoConnect: false });
  context.beforeCleanup.push(() => service.logger.queue);
  service.authenticated = true; service.runtime.desired = true; service.runtime.setStatus('Runnable');
  await service.login({ username: 'management', password: 'management-password' });
  const saved = await fs.readFile(path.join(context.userData, 'service-session.json'), 'utf8');
  assert.ok(!saved.includes('management-private-token')); assert.ok(!saved.includes('management-password'));
  const config = await new Config(context.userData, context.config.legacyRoot).init();
  const restored = await new RuntimeApp({ config, userData: context.userData, version: '1.1.1', windows, desktop: desktop() }).init({ timers: false, autoConnect: false });
  await restored.resumeService(); assert.equal(restored.serviceAuthenticated, true);
  assert.equal(restored.config.get('rpa.server'), 'https://business.example/api');
  assert.equal(restored.config.executorToken, 'business-private-token');
  await restored.logger.queue;
  await service.logoutService();
  assert.equal(service.authenticated, true); assert.equal(service.runtime.desired, true); assert.equal(windows.stops, 0);
  assert.equal(service.config.executorToken, 'business-private-token');
});

test('客户端管理请求与本机执行器请求分别携带各自的 Token', async t => {
  const control = await server(t, (call, _res, json) => { assert.equal(call.headers.authorization, 'Bearer management-secret'); json('0'); });
  const local = await server(t, (call, _res, json) => { assert.equal(call.headers.authorization, 'Bearer executor-secret'); json(0); });
  const { config } = await fixture(t, { server: control.base + '/api', port: local.port });
  config.serviceToken = 'management-secret';
  await config.setProperties({ 'rpa.server': 'https://business.example/api', 'rpa.token': 'executor-secret' });
  const api = new Api(config);
  await api.request('/robot/client/heartbeat');
  await api.request('/api/robot/start/status', { local: true });
  assert.equal(control.requests.length, 1); assert.equal(local.requests.length, 1);
});

test('未登录平台也可以向管理服务发送心跳、检查版本；管理凭据不会随地址变化泄漏', async t => {
  const control = await server(t, (call, res, json) => {
    if (call.url.pathname.endsWith('/oauth/token')) return res.end(JSON.stringify({ access_token: 'management-private-token' }));
    assert.equal(call.headers.authorization, 'Bearer management-private-token');
    if (call.url.pathname.endsWith('/check')) return json(1);
    if (call.url.pathname.includes('/latest/')) return json(null);
    return json('0');
  });
  const context = await fixture(t, { server: control.base + '/api', port: control.port });
  const service = await new RuntimeApp({ ...context, version: '1.1.1', windows: fakeWindows(), desktop: desktop() }).init({ timers: false, autoConnect: false });
  context.beforeCleanup.push(() => service.logger.queue);
  await service.login({ username: 'management', password: 'password' });
  assert.equal(service.authenticated, false); assert.equal(service.platforms.list().length, 0);
  await service.healthTick(); await service.checkUpdates();
  assert.ok(control.requests.some(call => call.url.pathname.endsWith('/heartbeat')));
  assert.ok(control.requests.some(call => call.url.pathname.includes('/latest/rpa-runtime')));
  assert.equal(service.config.get('rpa.server'), ''); assert.equal(service.config.executorToken, '');
  await service.config.save({ server: 'https://replacement.example/api' });
  assert.equal(service.config.serviceToken, '');
});
