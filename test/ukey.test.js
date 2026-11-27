'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { UkeyService } = require('../src/ukey-service');
const { validateDevice, parsePorts } = require('../src/ukey-native');
async function fixture(t) {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'ukey-test-'));
  t.after(() => fs.rm(userData, { recursive: true, force: true }));
  const row = { id: 42, status: 1, companyName: '测试单位', declareAccount: '123', hostIpAddress: '10.0.0.2', busId: '1-2', daemonIpAddress: '10.0.0.3', daemonPort: 9000, deviceIpAddress: '10.0.0.4', devicePort: 9001, port: 2, password: 'never-persist-this' };
  const calls = []; let attached = false; let failAttach = false; let failUnbind = false;
  const ports = () => 'Port 02: unrelated\n usbip://10.0.0.9:3240/3-4\n' + (attached ? 'Port 01: connected\n usbip://10.0.0.2:3240/1-2\n' : '');
  const request = async (url, method, body, token, form) => {
    calls.push({ url, method, body, token, form });
    const route = new URL(url).pathname;
    if (url.startsWith('https://cloud/')) assert.equal(token, 'cloud-token');
    else assert.equal(token, null);
    if (route.endsWith('api/user/current')) return { data: { id: 1, clientId: 12 } };
    if (route.endsWith('usbAccountPage')) return { data: { rows: [row], records: 21 } };
    if (route.endsWith('device/list')) return { data: { rows: [{ id: 3, version: '1' }] } };
    if (route.endsWith('getDictByKey')) return { data: [{ dictCode: '100', dictName: '公积金' }] };
    if (route.endsWith('/unbind') && failUnbind) throw Error('unbind offline');
    return { success: true };
  };
  const run = async args => {
    calls.push({ args });
    if (args[0] === 'port') return ports();
    if (args[0] === 'attach') { if (failAttach) throw Error('attach failed'); attached = true; }
    if (args[0] === 'detach') { assert.deepEqual(args, ['detach', '-p', '1']); attached = false; }
    return '';
  };
  const options = { userData, platforms: { authenticate: async id => { assert.equal(id, 'p'); return { url: 'https://cloud/api', token: 'cloud-token', username: 'u' }; } }, request, run };
  const service = await new UkeyService(options).init();
  await service.list('p', { page: 2, keyword: '单位' });
  return { service, calls, options, row, failAttach: () => { failAttach = true; }, failUnbind: value => { failUnbind = value; } };
}
test('UKey list uses selected cloud account and sanitizes row data', async t => {
  const { service, calls } = await fixture(t);
  const data = await service.list('p', { page: 2.7, keyword: '单位' });
  assert.equal(data.page, 2); assert.equal(data.rows[0].password, undefined);
  const list = calls.find(c => c.url?.endsWith('usbAccountPage'));
  assert.equal(list.body.start, 20); assert.equal(list.body.query.find(q => q.property === 'keyword').value, '单位');
  assert.deepEqual(list.body.query, [{ property: 'keyword', value: '单位' }]);
  assert.ok(!calls.some(c => /device\/list|getDictByKey/.test(c.url || '')));
});
test('mount, renewal and selective disconnect preserve unrelated USB ports', async t => {
  const { service, calls, options } = await fixture(t);
  await service.operate('p', 42, 'mount');
  assert.equal(service.mounted()[0].state, '已挂载');
  assert.ok(!(await fs.readFile(path.join(options.userData, 'ukey-mounts.json'), 'utf8')).includes('never-persist-this'));
  const reserve = calls.findIndex(c => c.url?.includes('userConnect?'));
  const bind = calls.findIndex(c => c.url?.endsWith('/bind'));
  const attach = calls.findIndex(c => c.args?.[0] === 'attach');
  assert.ok(reserve < bind && bind < attach);
  await service.operate('p', 42, 'renew');
  assert.ok(calls.some(c => c.url?.endsWith('userConnectRenewal/42') && c.method === 'PUT'));
  await service.operate('p', 42, 'disconnect');
  assert.equal(service.mounted().length, 0);
  assert.ok(calls.some(c => c.args?.[0] === 'detach'));
  assert.ok(calls.some(c => c.url?.endsWith('userDisconnect/42')));
});
test('the current user can renew and disconnect an executor mount without a Runtime journal', async t => {
  const f = await fixture(t);
  f.row.status = 2; f.row.userConnectionId = '1'; f.row.leftoverTime = -2;
  await f.service.list('p');
  assert.equal(f.service.mounted().length, 0);
  await f.service.operate('p', 42, 'renew');
  assert.equal(f.service.mounted().length, 0);
  assert.ok(f.calls.some(call => call.url?.endsWith('userConnectRenewal/42')));
  const run = f.service.run;
  let recoveredPort = true;
  f.service.run = async args => {
    if (args[0] === 'port') return 'Port 02: unrelated\n usbip://10.0.0.9:3240/3-4\n' +
      (recoveredPort ? 'Port 01: connected\n usbip://10.0.0.2:3240/1-2\n' : '');
    if (args[0] === 'detach') { assert.deepEqual(args, ['detach', '-p', '1']); recoveredPort = false; return ''; }
    return run(args);
  };
  await f.service.operate('p', 42, 'disconnect');
  assert.equal(recoveredPort, false);
  assert.ok(f.calls.some(call => call.url?.endsWith('/unbind')));
  assert.ok(f.calls.some(call => call.url?.endsWith('userDisconnect/42')));
  assert.equal(f.service.mounted().length, 0);
});
test('the current user can replug an externally mounted device after releasing its connection', async t => {
  const f = await fixture(t);
  f.row.status = 2; f.row.userConnectionId = 1; f.row.leftoverTime = -2;
  await f.service.list('p');
  await f.service.operate('p', 42, 'replug');
  const released = f.calls.findIndex(call => call.url?.endsWith('userDisconnect/42'));
  const hub = f.calls.findIndex(call => call.url?.endsWith('/hub/restartBusId'));
  assert.ok(released >= 0 && hub > released);
  assert.equal(f.service.mounted().length, 0);
});
test('cloud recovery checks fresh ownership even when the displayed record is stale or expired', async t => {
  const f = await fixture(t);
  f.row.status = 2; f.row.userConnectionId = 99; f.row.leftoverTime = -20;
  for (const action of ['renew', 'disconnect', 'replug']) {
    await assert.rejects(f.service.operate('p', 42, action), /未由当前登录账号占用/);
  }
  assert.equal(f.service.mounted().length, 0);
  assert.ok(!f.calls.some(call => /userConnectRenewal|userDisconnect|\/unbind|restartBusId/.test(call.url || '')));
  assert.ok(!f.calls.some(call => call.args?.[0] === 'detach'));
});
test('recovering an executor mount persists unfinished remote cleanup for retry after restart', async t => {
  const f = await fixture(t);
  f.row.status = 2; f.row.userConnectionId = 1; f.row.leftoverTime = -2;
  f.failUnbind(true);
  await assert.rejects(f.service.operate('p', 42, 'disconnect'), /远端解绑尚未确认/);
  assert.equal(f.service.records[0].reserveAttempted, false);
  assert.equal(f.service.records[0].bindAttempted, true);
  f.row.status = 1; delete f.row.userConnectionId;
  f.failUnbind(false);
  const restarted = await new UkeyService(f.options).init();
  await restarted.operate('p', 42, 'disconnect');
  assert.equal(restarted.mounted().length, 0);
});
test('failed attach retains cleanup journal across restart and supports retry', async t => {
  const f = await fixture(t); f.failAttach(); f.failUnbind(true);
  await assert.rejects(f.service.operate('p', 42, 'mount'), /清理未完成/);
  assert.equal(f.service.mounted()[0].state, '已释放，远端待确认');
  assert.match(f.service.mounted()[0].error, /云端占用已释放/);
  assert.ok(f.calls.some(c => c.url?.endsWith('userDisconnect/42')));
  f.failUnbind(false);
  const resumed = await new UkeyService(f.options).init();
  await resumed.operate('p', 42, 'disconnect');
  assert.equal(resumed.mounted().length, 0);
});
test('disconnect accepts already unbound daemon response and delayed local removal', async t => {
  const f = await fixture(t);
  await f.service.operate('p', 42, 'mount');
  const originalRun = f.service.run;
  let delayed = 0;
  f.service.run = async args => {
    const result = await originalRun(args);
    if (args[0] === 'detach') delayed = 2;
    if (args[0] === 'port' && delayed-- > 0) return result + 'Port 01: pending removal\n usbip://10.0.0.2:3240/1-2\n';
    return result;
  };
  const originalRequest = f.service.request;
  f.service.request = async (...args) => args[0].endsWith('/unbind') ? { success: false, message: "device with busid '1-2' was already not attached" } : originalRequest(...args);
  await f.service.operate('p', 42, 'disconnect');
  assert.equal(f.service.mounted().length, 0);
  assert.ok(f.calls.some(c => c.url?.endsWith('userDisconnect/42')));
});
test('disconnect retries transient daemon failure then releases cloud reservation', async t => {
  const f = await fixture(t);
  await f.service.operate('p', 42, 'mount');
  const request = f.service.request; let attempts = 0;
  f.service.request = async (...args) => {
    if (args[0].endsWith('/unbind') && ++attempts < 3) throw Error('temporary offline');
    return request(...args);
  };
  await f.service.operate('p', 42, 'disconnect');
  assert.equal(attempts, 3); assert.equal(f.service.mounted().length, 0);
});
test('replug disconnects local mount first and uses hub port without cloud token', async t => {
  const { service, calls } = await fixture(t);
  await service.operate('p', 42, 'mount');
  await service.operate('p', 42, 'replug');
  const hub = calls.findIndex(c => c.url?.endsWith('/hub/restartBusId'));
  assert.ok(calls.findIndex(c => c.url?.endsWith('userDisconnect/42')) < hub);
  assert.deepEqual(calls[hub].body, { busId: '2' }); assert.equal(calls[hub].form, true);
  assert.equal(service.mounted().length, 0);
});
test('invalid device arguments and unknown ports fail safely', () => {
  assert.throws(() => validateDevice({ hostIpAddress: 'host & calc' }), /地址无效/);
  assert.throws(() => parsePorts('unrecognized output'), /无法识别/);
  assert.deepEqual(parsePorts('Port 01: connected\n usbip://10.0.0.2:3240/1-2'), [{ port: '1', host: '10.0.0.2', busId: '1-2' }]);
});
test('daemon timeout does not block cloud release; retry never unbinds a new owner', async t => {
  const f = await fixture(t);
  await f.service.operate('p', 42, 'mount'); f.failUnbind(true);
  await assert.rejects(f.service.operate('p', 42, 'disconnect'), /本机已断开，云端占用已释放/);
  assert.equal(f.service.records[0].attachAttempted, false);
  assert.equal(f.service.records[0].reserveAttempted, false);
  assert.equal(f.service.records[0].bindAttempted, true);
  const unbinds = () => f.calls.filter(c => c.url?.endsWith('/unbind')).length;
  const previous = unbinds();
  f.row.status = 2; f.row.userConnectionId = 99;
  const restarted = await new UkeyService(f.options).init();
  assert.match(await restarted.operate('p', 42, 'disconnect'), /未操作新连接/);
  assert.equal(unbinds(), previous); assert.equal(restarted.mounted().length, 0);
});
test('cloud release failure remains retryable and is not reported as released', async t => {
  const f = await fixture(t); await f.service.operate('p', 42, 'mount'); f.failUnbind(true);
  const request = f.service.request;
  f.service.request = async (...args) => { if (args[0].includes('userDisconnect/')) throw Error('cloud offline'); return request(...args); };
  await assert.rejects(f.service.operate('p', 42, 'disconnect'), /云后台释放占用.*cloud offline/);
  assert.equal(f.service.mounted()[0].state, '待清理'); assert.equal(f.service.records[0].reserveAttempted, true);
  f.failUnbind(false); f.service.request = request;
  await f.service.operate('p', 42, 'disconnect'); assert.equal(f.service.mounted().length, 0);
});
test('replug never restarts a device reused after partial release', async t => {
  const f = await fixture(t); await f.service.operate('p', 42, 'mount'); f.failUnbind(true);
  await assert.rejects(f.service.operate('p', 42, 'disconnect'), /云端占用已释放/);
  f.row.status = 2; f.row.userConnectionId = 99;
  await assert.rejects(f.service.operate('p', 42, 'replug'), /未执行重新插拔/);
  assert.ok(!f.calls.some(c => c.url?.endsWith('/hub/restartBusId')));
});
test('unconfirmed local detach never releases remote device or cloud reservation', async t => {
  const f = await fixture(t); await f.service.operate('p', 42, 'mount');
  const run = f.service.run;
  f.service.run = async args => args[0] === 'port' ? 'Port 01: connected\n usbip://10.0.0.2:3240/1-2\n' : run(args);
  await assert.rejects(f.service.operate('p', 42, 'disconnect'), /本机USB\/IP断开/);
  assert.ok(!f.calls.some(c => /unbind|userDisconnect/.test(c.url || '')));
  assert.equal(f.service.records[0].reserveAttempted, true);
});
