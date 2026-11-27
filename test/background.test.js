'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RuntimeApp } = require('../src/runtime-app');
const { fixture, fakeWindows, desktop } = require('./helpers');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function setup(t) {
  const { config, userData, beforeCleanup } = await fixture(t);
  const service = await new RuntimeApp({ config, userData, version: 'test', windows: fakeWindows(), desktop: desktop(), api: { async request() { throw Error('offline'); } }, caAdapter: { async inspect() { return { installed: false, residue: false }; } } }).init({ timers: false, autoConnect: false });
  beforeCleanup.push(() => service.logger.queue);
  return service;
}
test('慢心跳不占用操作锁，用户仍可停止；过期的远程启动指令不执行', async t => {
  const service = await setup(t); const waiting = deferred(), entered = deferred();
  service.serviceAuthenticated = true;
  let requests = 0, commands = 0;
  service.api.request = async (_endpoint, options) => { if (options?.local) throw Error('offline'); requests++; entered.resolve(); return waiting.promise; };
  service.remote = async () => { commands++; };
  const tick = service.healthTick(); await entered.promise;
  assert.equal(service.busy, '');
  await service.healthTick(); assert.equal(requests, 1);
  await service.control('stop'); assert.equal(service.runtime.status, 'Closed');
  waiting.resolve('start'); await tick;
  assert.equal(commands, 0); assert.equal(service.runtime.status, 'Closed'); assert.equal(service.busy, '');
});
test('过期的本机探测结果不会覆盖用户停止后的状态', async t => {
  const service = await setup(t); const waiting = deferred(), entered = deferred();
  service.authenticated = true; service.runtime.desired = true; service.runtime.setStatus('Runnable');
  service.runtime.probe = async () => { entered.resolve(); return waiting.promise; };
  const tick = service.healthTick(); await entered.promise;
  service.runtime.stop = async () => { service.runtime.desired = false; service.runtime.setStatus('Closed'); };
  await service.control('stop'); waiting.resolve(1); await tick;
  assert.equal(service.runtime.status, 'Closed'); assert.equal(service.runtime.desired, false);
});
test('云端心跳等待期间仍能显示执行中和恢复就绪', async t => {
  const service = await setup(t); const heartbeat = deferred(), entered = deferred();
  service.authenticated = true; service.serviceAuthenticated = true;
  service.runtime.setStatus('Runnable');
  let localStatus = 0;
  service.api.request = async (_endpoint, options) => {
    if (options?.local) return localStatus;
    entered.resolve(); return heartbeat.promise;
  };
  const health = service.healthTick();
  try {
    await entered.promise;
    localStatus = 1; await service.pollLiveExecution();
    assert.equal(service.snapshot().status, 'Running');
    localStatus = 0; await service.pollLiveExecution();
    assert.equal(service.snapshot().status, 'Runnable');
  } finally { heartbeat.resolve('0'); await health; }
});
test('CA检测只读且合并重复请求，过期结果不覆盖安装操作状态', async t => {
  const service = await setup(t); const waiting = deferred(), entered = deferred(); let calls = 0;
  service.ca.adapter.inspect = async () => { calls++; entered.resolve(); return waiting.promise; };
  const refresh = service.refreshCa(); await entered.promise;
  assert.equal(service.refreshCa(), refresh); assert.equal(service.busy, ''); assert.equal(service.snapshot().caRefreshing, true);
  const record = service.ca.records[0];
  await service.run('模拟驱动操作', async () => { service.ca.states.set(record.id, { status: '已安装' }); });
  waiting.resolve({ installed: false, residue: false }); await refresh;
  assert.equal(calls, 1); assert.equal(service.ca.states.get(record.id).status, '已安装'); assert.equal(service.snapshot().caRefreshing, false);
});
