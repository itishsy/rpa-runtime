'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createDebugGateway, verifyFrpClient } = require('../src/debug-tunnel');
const { server } = require('./helpers');

test('自定义 FRP 客户端拒绝远程路径、其他程序和不存在的文件', async () => {
  await assert.rejects(verifyFrpClient('\\\\server\\share\\frpc.exe'), /本地磁盘/);
  await assert.rejects(verifyFrpClient('C:/tools/other.exe'), /本地磁盘/);
  await assert.rejects(verifyFrpClient('C:/rpa-runtime-test-missing/frpc.exe'), /无法读取/);
});

test('穿透只转发状态和已认证的 IDE 调试及账号请求', async t => {
  const executor = await server(t, (call, _res, json) => json({ method: call.method, body: call.body.toString() }));
  const debugToken = 'test-token-1234567890';
  const gateway = createDebugGateway(executor.port, () => debugToken);
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => { gateway.destroyConnections(); return new Promise(resolve => gateway.close(resolve)); });
  const base = `http://127.0.0.1:${gateway.address().port}`;
  const post = (route, token = '', body) => fetch(base + route, { method: 'POST', headers: { 'x-rpa-debug-token': token }, body });
  assert.equal((await fetch(base + '/api/robot/start/usb/open/1')).status, 404);
  assert.equal((await post('/api/robot/debug/runs', 'wrong')).status, 401);
  assert.equal((await post('/api/robot/task/listAllTask?appCode=demo')).status, 401);
  assert.equal(executor.requests.length, 0);
  assert.equal((await fetch(base + '/api/robot/start/status')).status, 200);
  assert.equal((await post('/api/robot/task/listAllTask?appCode=demo', debugToken)).status, 200);
  const result = await (await post('/api/robot/debug/runs', debugToken, JSON.stringify({ flowCode: 'test' }))).json();
  assert.deepEqual(JSON.parse(result.data.body), { flowCode: 'test' });
  assert.equal(executor.requests[1].url.searchParams.get('appCode'), 'demo');
  assert.equal(executor.requests[2].headers['x-rpa-debug-token'], debugToken);
});
