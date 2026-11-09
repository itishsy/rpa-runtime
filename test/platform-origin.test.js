'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PlatformService } = require('../src/platform-service');
const { fixture, server, fakeSafeStorage, fakeWindows, desktop } = require('./helpers');
const { RuntimeApp } = require('../src/runtime-app');

test('平台切换只更新执行器配置，版本检测、下载、上传和心跳始终使用独立服务端及凭据', async t => {
  async function endpoint(label) {
    return server(t, (call, res, json) => {
      if (call.url.pathname === '/api/oauth/token') return res.end(JSON.stringify({ access_token: `${label}-secret`, expires_in: 3600, custId: label, custName: label }));
      if (call.url.pathname === '/api/oauth/check_token') return res.end(JSON.stringify({ active: true, exp: Math.floor(Date.now() / 1000) + 3600 }));
      throw new Error('业务平台不应收到客户端管理请求');
    });
  }
  const first = await endpoint('first'); const second = await endpoint('second');
  let controlBase;
  const control = await server(t, (call, res, json) => {
    if (call.url.pathname === '/api/oauth/token') return res.end(JSON.stringify({ access_token: 'control-secret' }));
    assert.equal(call.headers.authorization, 'Bearer control-secret');
    if (call.url.pathname.endsWith('/check')) return json(1);
    if (call.url.pathname === '/api/robot/client/latest/rpa-runtime') return json({ version: '1.2.0', fileName: 'rpa-runtime-1.2.0-setup.exe', fileUrl: controlBase + '/api/download/runtime' });
    if (call.url.pathname.startsWith('/api/robot/client/latest/')) return json(null);
    if (call.url.pathname === '/api/download/runtime') return res.end('test installer');
    return json('0');
  }); controlBase = control.base;
  const context = await fixture(t, { server: control.base + '/api', port: control.port });
  const service = await new RuntimeApp({ ...context, version: '1.1.0', windows: fakeWindows(), desktop: desktop() }).init({ timers: false, autoConnect: false });
  context.beforeCleanup.push(async () => { await service.logger.queue; await service.platforms.queue; });
  await service.login({ username: 'management', password: 'management-password' });
  assert.equal(service.platforms.list().length, 0); assert.equal(service.config.executorToken, '');
  const request = service.api.request.bind(service.api);
  service.api.request = (url, options) => options?.local ? Promise.reject(new Error('closed')) : request(url, options);
  const { platforms } = await service.savePlatforms([
    { name: 'first', url: first.base + '/api', username: 'first', password: 'password1' },
    { name: 'second', url: second.base + '/api', username: 'second', password: 'password2' }
  ]);
  await service.switchPlatform(platforms[0].id); await service.healthTick();
  await service.switchPlatform(platforms[1].id); await service.healthTick();
  assert.equal(service.config.settings.server, control.base + '/api');
  assert.equal(service.config.get('rpa.server'), second.base + '/api');
  assert.equal(service.config.executorToken, 'second-secret'); assert.equal(service.config.serviceToken, 'control-secret');
  assert.equal(control.requests.at(-1).headers.authorization, 'Bearer control-secret');
  assert.equal(control.requests.at(-1).url.pathname, '/api/robot/client/heartbeat');
  await service.checkUpdates(); await service.applyUpdates();
  assert.ok(service.updater.clientPending);
  await service.logger.queue; await service.uploadFile('logs/runtime.log');
  assert.ok(control.requests.some(call => call.url.pathname === '/api/download/runtime'));
  assert.ok(control.requests.some(call => call.url.pathname === '/api/robot/client/log'));
  for (const target of [first, second]) assert.ok(target.requests.every(call => /\/oauth\/(token|check_token)$/.test(call.url.pathname)));
  assert.equal(service.snapshot().currentPlatform.username, 'second');
  await service.config.syncRuntime(); assert.equal(service.config.get('rpa.server'), second.base + '/api');
  assert.equal(service.config.executorToken, 'second-secret');
  await service.logout(); assert.equal(service.serviceAuthenticated, true); assert.equal(service.config.serviceToken, 'control-secret');
  await service.healthTick(); assert.equal(control.requests.at(-1).url.pathname, '/api/robot/client/heartbeat');
  await service.logger.queue;
});

test('缓存失效时自动重新登录，其他账号的缓存保持原样', async t => {
  const { userData } = await fixture(t); let now = 1000000, logins = 0;
  const store = await new PlatformService({ userData, safeStorage: fakeSafeStorage, now: () => now,
    request: async (url, fields) => url.endsWith('/check_token') ? { active: false } : { access_token: `${fields.username}-${++logins}`, expires_in: 3600, custId: fields.username, custName: fields.username }
  }).init();
  await store.save([{ name: 'a', url: 'https://a.example/api', username: 'a', password: 'a-pass' }, { name: 'b', url: 'https://b.example/api', username: 'b', password: 'b-pass' }]);
  const ids = store.list().map(item => item.id); const secondToken = store.get(ids[1]).tokenEncrypted;
  const old = store.get(ids[0]).tokenEncrypted;
  await store.authenticate(ids[0]); assert.notEqual(store.get(ids[0]).tokenEncrypted, old);
  assert.equal(store.get(ids[1]).tokenEncrypted, secondToken);
  now += 4000000; assert.equal(store.list()[0].status, '待刷新');
  await store.authenticate(ids[0]); assert.equal(store.list()[0].status, '已登录');
  assert.equal(store.get(ids[1]).tokenEncrypted, secondToken);
});
