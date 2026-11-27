'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
test('expired cloud-owned mounts show overdue status and enable owner recovery without local records', () => {
  const elements = new Map();
  const get = selector => {
    if (!elements.has(selector)) elements.set(selector, { innerHTML: '', textContent: '', elements: [] });
    return elements.get(selector);
  };
  const sandbox = vm.createContext({
    document: { addEventListener() {} }, $: get, icon: () => '', button: () => '',
    escapeHtml: value => String(value),
    state: { currentPlatform: { id: 'p', name: '平台', username: 'user' }, platforms: [], busy: '同步运行状态', ukeyMounted: [] }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/ukey-view.js'), 'utf8'), sandbox);
  vm.runInContext(`ukeyModel.platformId='p';ukeyModel.data={userId:1,page:1,total:2,rows:[
    {id:42,status:2,userConnectionId:'1',leftoverTime:-2,deviceIpAddress:'10.0.0.4',port:2},
    {id:43,status:2,userConnectionId:99,leftoverTime:-5,deviceIpAddress:'10.0.0.4',port:3}
  ]};renderUkeys();`, sandbox);
  const html = get('#ukey-table').innerHTML;
  assert.match(html, /占用已超时/);
  assert.match(html, /已超时 2 分钟/);
  assert.doesNotMatch(html, /剩余 -/);
  for (const name of ['renew', 'disconnect', 'replug']) {
    const ownerButton = html.match(new RegExp('<button[^>]*data-action="ukey-' + name + '"[^>]*data-id="42"[^>]*>'))[0];
    const otherButton = html.match(new RegExp('<button[^>]*data-action="ukey-' + name + '"[^>]*data-id="43"[^>]*>'))[0];
    assert.doesNotMatch(ownerButton, /disabled/);
    assert.match(otherButton, /disabled/);
  }
});
test('UKey confirmation refreshes rows on both success and cleanup error, preserving keyword and error', async () => {
  for (const failed of [false, true]) {
    const events = {}; let queries = 0; let renders = 0;
    const sandbox = vm.createContext({
      document: { addEventListener: (type, listener) => { events[type] = listener; } },
      state: { currentPlatform: { id: 'p' } }, page: 'ukey', $: () => null,
      confirm: async () => true, toast() {},
      api: {
        operateUkey: async () => { if (failed) throw Error('远端设备解绑：暂时离线'); return { message: '已断开' }; },
        queryUkeys: async filters => { queries++; assert.equal(filters.keyword, '单位'); return { platformId: 'p', rows: [{ status: 1 }] }; }
      },
      rendered: () => { renders++; }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/ukey-view.js'), 'utf8'), sandbox);
    vm.runInContext("renderUkeys = rendered; ukeyModel.platformId='p'; ukeyModel.filters={keyword:'单位',page:1};", sandbox);
    await events.click({ target: { closest: () => ({ disabled: false, dataset: { action: 'ukey-disconnect', platform: 'p', id: '42' } }) } });
    assert.equal(queries, 1); assert.ok(renders > 0);
    assert.equal(vm.runInContext('ukeyModel.data.rows[0].status', sandbox), 1);
    assert.equal(vm.runInContext('ukeyModel.loading', sandbox), false);
    assert.equal(vm.runInContext('ukeyModel.error', sandbox), failed ? '远端设备解绑：暂时离线' : '');
  }
});
