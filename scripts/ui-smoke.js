'use strict';

const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const assert = require('node:assert/strict');

async function main() {
  const captureScreenshots = !process.argv.includes('--no-screenshots');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rpa-runtime-ui-'));
  const userData = path.join(temporary, 'user'); const workPath = path.join(temporary, 'work');
  const errors = [];
  let runtimeAlive = true;
  let runtimeStatus = 0;
  let expiredUkeyOwner = null;
  const serviceRequests = [], platformRequests = [];
  const server = http.createServer((req, res) => {
    serviceRequests.push({ url: req.url, authorization: req.headers.authorization });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/api/oauth/token')) {
      const username = new URL(req.url, 'http://localhost').searchParams.get('username');
      return res.end(JSON.stringify({ access_token: `ui-service-token-${username}` }));
    }
    if (req.url.startsWith('/api/oauth/check_token')) return res.end(JSON.stringify({ active: true, exp: Math.floor(Date.now() / 1000) + 3600 }));
    if (req.url.startsWith('/api/robot/client/check')) return res.end(JSON.stringify({ code: 200, data: 1 }));
    if (req.url.startsWith('/api/robot/client/heartbeat')) return res.end(JSON.stringify({ code: 200, data: '0' }));
    res.statusCode = 404; res.end(JSON.stringify({ code: 404, message: '未发布组件' }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port;
  const platformServer = http.createServer((req, res) => {
    platformRequests.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/api/oauth/token')) {
      const username = new URL(req.url, 'http://localhost').searchParams.get('username');
      return res.end(JSON.stringify({ access_token: `ui-platform-token-${username}`, expires_in: 3600, custId: username, custName: `${username} 客户` }));
    }
    if (req.url.startsWith('/api/oauth/check_token')) return res.end(JSON.stringify({ active: true, exp: Math.floor(Date.now() / 1000) + 3600 }));
    if (req.url.startsWith('/api/api/user/current')) return res.end(JSON.stringify({data:{id:1,clientId:2}}));
    if (req.url.startsWith('/api/robot/usbKey/usbAccountPage')) return res.end(JSON.stringify({data:{rows:[{
      id:42,status:expiredUkeyOwner == null ? 1 : 2,companyName:'UKey测试单位',declareAccount:'123',declareSystemName:'公积金',
      hostIpAddress:'10.0.0.2',busId:'1-2',deviceIpAddress:'10.0.0.4',devicePort:9001,port:2,
      ...(expiredUkeyOwner == null ? {} : { userConnectionId: expiredUkeyOwner, userConnectionName: '测试使用人', leftoverTime: -2 })
    }],records:1}}));
    if (req.url.startsWith('/api/robot/device/list')) return res.end(JSON.stringify({data:{rows:[]}}));
    if (req.url.startsWith('/api/policy/sys/dict/getDictByKey')) return res.end(JSON.stringify({data:[]}));
    res.statusCode = 404; res.end('{}');
  });
  platformServer.listen(0, '127.0.0.1'); await once(platformServer, 'listening');
  const platformUrl = `http://127.0.0.1:${platformServer.address().port}/api`;
  const robotServer = http.createServer((_req, res) => { if (!runtimeAlive) res.statusCode = 503; res.end(String(runtimeStatus)); });
  robotServer.listen(0, '127.0.0.1'); await once(robotServer, 'listening');
  await fs.mkdir(userData, { recursive: true }); await fs.mkdir(path.join(workPath, 'bin'), { recursive: true });
  await fs.writeFile(path.join(userData, 'settings.json'), JSON.stringify({ server: `http://127.0.0.1:${port}/api`, workPath, machineCode: 'RPA-TEST-001', port: robotServer.address().port, autoStart: false, launchAtLogin: false, autoUpdate: false }));
  for (const file of ['startup.bat', 'rpa-robot-0.0.1.jar', 'bin/java.exe']) await fs.writeFile(path.join(workPath, file), '');
  await fs.writeFile(path.join(workPath, 'startup.bat'), '@echo off\r\nexit /b 0\r\n');
  let application;
  try {
    const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE;
    const packaged = process.argv.includes('--packaged');
    const executablePath = packaged ? path.resolve(process.env.RPA_RUNTIME_PACKAGED_EXE || 'dist/win-unpacked/rpa-runtime.exe') : require('electron');
    application = await electron.launch({ executablePath, args: [...(packaged ? [] : [path.resolve(__dirname, '..')]), '--ui-test', `--runtime-user-data=${userData}`], env: environment, timeout: 30000 });
    const window = await application.firstWindow();
    window.on('pageerror', error => errors.push(error.message));
    await window.waitForSelector('#robot-hero');
    await window.waitForFunction(() => document.querySelector('.app-brand-icon')?.naturalWidth > 0);
    assert.equal(await window.title(), 'RPA Runtime');
    assert.equal(await window.evaluate(() => typeof window.require), 'undefined');
    await window.click('[data-page="ca"]');
    await window.waitForFunction(() => document.querySelector('#ca-table').textContent.includes('未安装'));
    assert.equal(await window.locator('#ca-table tr').count(), 8);
    const meizhou = window.locator('[data-ca-id="meizhou-gjj"]');
    assert.match(await meizhou.innerText(), /梅州公积金 CA 驱动/);
    assert.match(await meizhou.innerText(), /向导自动确认/);
    assert.equal(await meizhou.locator('[data-action="ca-install"]').isEnabled(), true);
    const huizhou = window.locator('[data-ca-id="huizhou-gjj"]');
    assert.match(await huizhou.innerText(), /惠州公积金CA驱动/);
    assert.match(await huizhou.innerText(), /暂停安装/);
    assert.match(await huizhou.innerText(), /蓝屏/);
    assert.equal(await huizhou.locator('[data-action="ca-install"]').isEnabled(), false);
    const nanchang = await window.locator('[data-ca-id="nanchang-gjj"]').innerText();
    assert.ok(nanchang.includes('南昌') && nanchang.includes('江西CA海泰用户工具') && nanchang.includes('JITComVCTK') && nanchang.includes('向导自动确认'));
    const chengdu = await window.locator('[data-ca-id="chengdu-gjj"]').innerText();
    assert.ok(chengdu.includes('成都') && chengdu.includes('静默安装') && chengdu.includes('卸载'));
    assert.equal(await window.locator('[data-ca-id="chengdu-gjj"] [data-action="ca-install"]').isEnabled(), true);
    assert.equal(await window.locator('[data-ca-id="dongguan-gjj"]').count(), 0);
    assert.equal(await window.locator('[data-ca-id="dongguan-gjj-compat"]').count(), 0);
    const dongguan = await window.locator('[data-ca-id="dongguan-gjj-rpa"]').innerText();
    assert.ok(dongguan.includes('东莞') && dongguan.includes('向导自动确认') && dongguan.includes('卸载'));
    assert.equal(await window.locator('[data-ca-id="dongguan-gjj-rpa"] [data-action="ca-install"]').isEnabled(), true);
    runtimeAlive = false;
    const prepared = await window.evaluate(async () => {try { await window.runtime.caOperate('dongguan-gjj-rpa','install');return 'unexpected'; } catch(error) {return error.message;} });
    runtimeAlive = true;
    assert.match(prepared, /界面验证不会安装驱动/);
    const tianjin = await window.locator('[data-ca-id="tianjin-gjj-sb"]').innerText();
    assert.ok(tianjin.includes('公积金') && tianjin.includes('社会保险') && tianjin.includes('静默安装'));
    assert.ok((await window.locator('[data-ca-id="suzhou-gjj"]').innerText()).includes('苏州'));
    assert.ok((await window.locator('[data-ca-id="suzhou-gjj"]').innerText()).includes('静默安装'));
    await window.click('[data-ca-id="suzhou-gjj"] [data-action="ca-install"]');
    await window.waitForFunction(() => document.querySelector('#confirm-dialog').open);
    assert.ok((await window.locator('#confirm-message').innerText()).includes('拔出CA USBKey'));
    await window.click('#confirm-dialog [value="cancel"]');
    assert.ok((await window.locator('#ca-table').innerText()).includes('青岛'));
    assert.ok((await window.locator('#ca-table').innerText()).includes('向导自动确认'));
    assert.equal((await window.evaluate(() => window.runtime.state())).caDrivers[0].automatic, true);
    assert.equal(await window.locator('[data-ca-id="qingdao-gjj"] [data-action="ca-install"]').isEnabled(), true);
    assert.equal(await window.locator('[data-ca-id="qingdao-gjj"] [data-action="ca-uninstall"]').isDisabled(), true);
    await window.click('[data-ca-id="qingdao-gjj"] [data-action="ca-install"]');
    await window.waitForFunction(() => document.querySelector('#confirm-dialog').open);
    await window.click('#confirm-dialog [value="cancel"]');
    if (captureScreenshots) {
      await fs.mkdir(path.resolve('artifacts'), { recursive: true });
      await window.screenshot({ path: path.resolve('artifacts/ca-drivers.png') });
    }
    await window.click('[data-page="settings"]');
    assert.deepEqual(await window.locator('[data-settings-tab]').allTextContents(), ['常规设置', '后台服务', '开发调试', '运行策略']);
    assert.equal(await window.locator('[name="executionMode"]').count(), 0);
    assert.equal(await window.locator('[name="healthSeconds"]').count(), 0);
    await window.click('[data-settings-tab="debug"]');
    runtimeAlive = false;
    await window.selectOption('#settings-form [name="executionMode"]', 'development');
    assert.equal(await window.locator('#debug-database-fields').isVisible(), true);
    assert.equal(await window.locator('[name="debugMountUkey"]').isChecked(), false);
    await window.check('[name="debugMountUkey"]');
    await window.fill('#settings-form [name="debugDatabaseUrl"]', 'jdbc:mysql://127.0.0.1:3306/rpa_dev');
    await window.fill('#settings-form [name="debugDatabaseUsername"]', 'developer');
    await window.fill('#settings-form [name="debugDatabasePassword"]', 'ui-database-password');
    await window.click('#save-settings');
    await window.waitForFunction(() => state.settings.executionMode === 'development' && !state.busy);
    assert.equal(await window.locator('.local-device [data-field="execution-mode"]').innerText(), '开发模式');
    assert.equal(await window.locator('.local-device [data-field="machine-short"]').isVisible(), false);
    assert.equal(await window.locator('#settings-form [name="debugDatabasePassword"]').inputValue(), '');
    assert.match(await fs.readFile(path.join(workPath, 'application.properties'), 'utf8'), /^developer\.mysql\.activated=on\r?$/m);
    assert.match(await fs.readFile(path.join(workPath, 'application.properties'), 'utf8'), /^developer\.ukey\.enabled=true\r?$/m);
    assert.ok(!(await fs.readFile(path.join(userData, 'settings.json'), 'utf8')).includes('ui-database-password'));
    await window.click('[data-settings-tab="policy"]');
    assert.equal(await window.locator('[name="executionMode"]').count(), 0);
    await window.fill('[name="healthSeconds"]', '15');
    await window.click('#save-settings');
    await window.waitForFunction(() => state.settings.healthSeconds === 15 && !state.busy);
    assert.equal((await window.evaluate(() => window.runtime.state())).settings.executionMode, 'development');
    assert.match(await fs.readFile(path.join(workPath, 'application.properties'), 'utf8'), /^developer\.mysql\.activated=on\r?$/m);
    await window.click('[data-settings-tab="debug"]');
    const debugOverview = await window.evaluate(() => {
      const saved = state;
      state = { ...state, status: 'Runnable', authenticated: true, installed: true }; navigate('overview');
      const ready = { title: $('#hero-title').textContent, description: $('#hero-description').textContent };
      state = { ...state, status: 'Running' }; update();
      const runningTitle = $('#hero-title').textContent;
      state = saved; navigate('settings');
      return { ready, runningTitle };
    });
    assert.equal(debugOverview.ready.title, '机器人已就绪');
    assert.equal(debugOverview.ready.description, '开发模式，正在等待自动化任务。');
    assert.equal(debugOverview.runningTitle, '正在执行任务');
    await window.selectOption('#settings-form [name="executionMode"]', 'debug');
    await window.check('[name="debugTunnelEnabled"]');
    await window.fill('[name="debugTunnelHost"]', '127.0.0.1');
    await window.fill('[name="debugTunnelServerPort"]', '7001');
    await window.click('#save-settings');
    await window.waitForFunction(() => state.settings.executionMode === 'debug' && !state.busy);
    assert.equal(await window.locator('[data-field="execution-mode"]').innerText(), '调试模式');
    assert.equal(await window.locator('#debug-tunnel-status').innerText(), '等待调试执行器启动');
    const tunnelState = await window.evaluate(() => window.runtime.state());
    assert.equal(tunnelState.settings.debugTunnelServerPort, 7001);
    assert.equal(tunnelState.debugTunnelAddress, 'http://127.0.0.1:19091');
    assert.equal(await window.locator('[name="debugTunnelExecutable"], [name="debugTunnelRemotePort"]').count(), 0);
    assert.equal(await window.locator('.local-device [data-field="machine-short"]').isVisible(), false);
    await window.waitForFunction(() => document.querySelector('#debug-code-value').value.length === 32);
    const code = await window.locator('#debug-code-value').inputValue();
    assert.match(code, /^[A-Za-z0-9_-]{32}$/);
    const debugProperties = await fs.readFile(path.join(workPath, 'application.properties'), 'utf8');
    assert.ok(debugProperties.includes(`rpa.debug.access-token=${code}`));
    assert.doesNotMatch(debugProperties, /rpa\.debug\.temporary-token/);
    assert.match(debugProperties, /^developer\.mysql\.activated=off\r?$/m);
    await window.click('[data-settings-tab="general"]');
    await window.click('[data-settings-tab="debug"]');
    await window.waitForFunction(expected => document.querySelector('#debug-code-value').value === expected, code);
    await application.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.testCopiedDebugToken = text; }; });
    await window.click('[data-action="copy-debug-token"]');
    await window.waitForFunction(() => document.querySelector('#toasts').textContent.includes('调试令牌已复制'));
    assert.ok(await application.evaluate((_electron, expected) => globalThis.testCopiedDebugToken === expected, code));
    await window.click('[data-action="generate-debug-code"]');
    await window.waitForFunction(previous => {
      const token = document.querySelector('#debug-code-value').value;
      return token.length === 32 && token !== previous;
    }, code);
    const rotated = await window.locator('#debug-code-value').inputValue();
    await window.selectOption('#settings-form [name="executionMode"]', 'production');
    await window.click('#save-settings');
    await window.waitForFunction(() => state.settings.executionMode === 'production' && !state.busy);
    assert.equal(await window.locator('[data-field="execution-mode"]').innerText(), '生产模式');
    assert.equal(await window.locator('.local-device [data-field="machine-short"]').isVisible(), true);
    assert.ok((await fs.readFile(path.join(workPath, 'application.properties'), 'utf8')).includes(`rpa.debug.access-token=${rotated}`));
    assert.equal(await window.locator('#debug-database-fields').isVisible(), false);
    await window.click('[data-settings-tab="general"]');
    runtimeAlive = true;
    await window.fill('[name="machineCode"]', 'RPA-TEST-EDIT');
    await window.click('#save-settings');
    await window.waitForFunction(() => state.settings.machineCode === 'RPA-TEST-EDIT' && !state.busy);
    assert.equal(JSON.parse(await fs.readFile(path.join(userData, 'settings.json'), 'utf8')).machineCode, 'RPA-TEST-EDIT');
    assert.match(await window.locator('#current-backend-summary').innerText(), /尚未选择云后台服务/);
    assert.equal(await window.locator('[name="server"], [data-action="service-login"]').count(), 0);
    await window.click('[data-action="add-current-backend"]');
    assert.equal(await window.locator('[data-settings-tab="backends"]').getAttribute('aria-selected'), 'true');
    await window.waitForFunction(() => document.querySelector('#platform-dialog').open);
    await window.click('#platform-dialog [data-action="close-platform"]');
    runtimeAlive = false;
    await window.click('[data-page="components"]');
    await window.click('[data-action="service-login"]');
    await window.fill('#login-form [name="username"]', 'management'); await window.fill('#login-form [name="password"]', 'management-password');
    await window.click('#login-submit');
    await window.waitForFunction(() => !document.querySelector('#login-dialog').open);
    assert.equal((await window.evaluate(() => window.runtime.state())).serviceAuthenticated, true);
    await window.click('[data-page="settings"]');
    await window.click('[data-settings-tab="backends"]');
    assert.equal(await window.locator('[data-page="platforms"]').count(), 0);
    await window.click('.heading-actions [data-action="add-platform"]');
    assert.equal(await window.locator('#platform-form [name="url"]').inputValue(), 'https://rpa.seebon.com/api');
    await window.selectOption('#platform-form [name="deploymentType"]', 'standalone');
    assert.equal(await window.locator('#platform-form [name="url"]').inputValue(), '');
    assert.equal(await window.locator('#platform-form [name="url"]').evaluate(node => node.validity.valueMissing), true);
    await window.fill('#platform-form [name="name"]', '生产业务平台');
    await window.fill('#platform-form [name="url"]', platformUrl);
    await window.fill('#platform-form [name="username"]', 'tester');
    await window.fill('#platform-form [name="password"]', 'test-password');
    await window.click('#platform-save'); await window.waitForFunction(() => !document.querySelector('#platform-dialog').open);
    const first = (await window.evaluate(() => window.runtime.state())).platforms[0];
    await window.click('[data-page="overview"]');
    assert.equal(await window.locator('.hero-actions button').count(), 3);
    assert.equal(await window.locator('[data-action="start"]').count(), 1);
    await window.click('.account-button');
    await window.selectOption('#backend-switch-form [name="backendId"]', first.id);
    await window.click('#backend-switch-submit');
    await window.waitForFunction(() => state.status === 'New' && state.busy);
    // Simulate the service becoming ready after its launcher has run.
    runtimeAlive = true;
    await window.waitForFunction(() => state.currentPlatform?.username === 'tester' && !state.busy);
    assert.equal(await window.locator('.page-heading h1').innerText(), first.name);
    assert.equal(await window.locator('#overview-username').innerText(), 'tester');
    assert.equal(await window.locator('#active-context').count(), 0);
    runtimeAlive = true;
    await window.click('[data-action="refresh-platforms"]');
    await window.waitForFunction(() => document.querySelector('#hero-title').textContent === '机器人已就绪');
    assert.equal(await window.locator('.account-button [data-field="account"]').innerText(), 'tester');
    await window.click('[data-page="ukey"]');
    await window.waitForFunction(() => document.querySelector('#ukey-table').textContent.includes('UKey测试单位') && !state.busy);
    assert.equal(await window.locator('#ukey-table [data-action="ukey-mount"]').isEnabled(), true);
    assert.equal(await window.locator('#ukey-table [data-action="ukey-disconnect"]').isDisabled(), true);
    assert.equal(await window.locator('#ukey-filter select').count(), 0);
    assert.equal(await window.locator('#ukey-filter input').count(), 1);
    await window.fill('#ukey-filter [name="keyword"]', '测试');
    await window.click('#ukey-filter button[type="submit"]');
    await window.waitForFunction(() => !state.busy && !ukeyModel.loading);
    assert.equal(await window.locator('#ukey-filter [name="keyword"]').inputValue(), '测试');
    expiredUkeyOwner = 1;
    await window.click('[data-action="ukey-refresh"]');
    await window.waitForFunction(() => document.querySelector('#ukey-table').textContent.includes('已超时 2 分钟') && !state.busy);
    assert.doesNotMatch(await window.locator('#ukey-table').innerText(), /剩余 -/);
    for (const action of ['renew', 'disconnect', 'replug']) {
      assert.equal(await window.locator(`#ukey-table [data-action="ukey-${action}"]`).isEnabled(), true);
    }
    expiredUkeyOwner = 99;
    await window.click('[data-action="ukey-refresh"]');
    await window.waitForFunction(() => !state.busy && !ukeyModel.loading && ukeyModel.data.rows[0].userConnectionId === 99);
    for (const action of ['renew', 'disconnect', 'replug']) {
      assert.equal(await window.locator(`#ukey-table [data-action="ukey-${action}"]`).isDisabled(), true);
    }
    assert.ok(platformRequests.includes('/api/robot/usbKey/usbAccountPage'));

    await window.click('[data-page="overview"]');
    await window.waitForFunction(() => document.querySelector('#hero-title').textContent === '机器人已就绪');
    // The local fixture already responds on the runtime port, so no OS process is launched.
    const rendererState = await window.evaluate(() => window.runtime.state());
    assert.equal(rendererState.status, 'Runnable'); assert.equal(rendererState.installed, true);
    assert.equal(await window.locator('.hero-actions [data-action="start"]').isDisabled(), true);
    assert.equal(await window.locator('.hero-actions [data-action="stop"]').isEnabled(), true);
    assert.equal(await window.locator('.hero-actions [data-action="restart"]').isEnabled(), true);
    await window.click('[data-page="ca"]');
    await window.waitForFunction(() => !state.caRefreshing);
    assert.equal(await window.locator('[data-ca-id="chengdu-gjj"] [data-action="ca-install"]').isEnabled(), true);
    assert.equal(await window.locator('[data-action="ca-stop-runtime"]').count(), 0);
    assert.equal(await window.locator('[data-action="refresh-ca"]').isEnabled(), true);
    await window.click('[data-page="settings"]'); await window.click('[data-settings-tab="backends"]');
    await window.click('.heading-actions [data-action="add-platform"]');
    await window.selectOption('#platform-form [name="deploymentType"]', 'standalone');
    await window.fill('#platform-form [name="name"]', '备用生产平台');
    await window.fill('#platform-form [name="url"]', platformUrl);
    await window.fill('#platform-form [name="username"]', 'backup-user');
    await window.fill('#platform-form [name="password"]', 'backup-private-password');
    await window.click('#platform-save');
    await window.waitForFunction(() => !document.querySelector('#platform-dialog').open);
    assert.equal(await window.locator('#platform-table tr').count(), 2);
    const beforeSwitch = await window.evaluate(() => window.runtime.state());
    const target = beforeSwitch.platforms.find(item => item.username === 'backup-user');
    assert.equal(target.status, '已登录'); assert.equal(beforeSwitch.currentPlatform.username, 'tester');
    await window.click(`[data-platform-id="${target.id}"] [data-action="edit-platform"]`);
    assert.equal(await window.locator('#platform-form [name="deploymentType"]').inputValue(), 'standalone');
    assert.equal(await window.locator('#platform-form [name="url"]').inputValue(), platformUrl);
    assert.equal(await window.locator('#platform-form [name="password"]').inputValue(), '');
    assert.equal(await window.locator('#platform-form [name="password"]').getAttribute('placeholder'), '已保存，留空不修改');
    await window.click('#platform-dialog [data-action="close-platform"]');
    runtimeAlive = false;
    await window.click('[data-page="overview"]');
    await window.click('.account-button');
    await window.selectOption('#backend-switch-form [name="backendId"]', target.id);
    await window.click('#backend-switch-submit');
    await window.waitForFunction(() => state.status === 'New' && state.busy);
    runtimeAlive = true;
    await window.waitForFunction(() => !document.querySelector('#backend-switch-dialog').open);
    await window.waitForFunction(() => state.currentPlatform?.username === 'backup-user' && !state.busy);
    assert.equal(await window.locator('.page-heading h1').innerText(), target.name);
    assert.equal(await window.locator('#overview-username').innerText(), 'backup-user');
    runtimeAlive = true;
    await window.click('[data-action="refresh-platforms"]');
    await window.waitForFunction(() => document.querySelector('#hero-title').textContent === '机器人已就绪');
    await window.waitForFunction(() => document.querySelector('.account-button [data-field="account"]').textContent === 'backup-user');
    assert.equal(await window.locator('.account-button [data-field="account"]').innerText(), 'backup-user');
    const credentialsFile = await fs.readFile(path.join(userData, 'platform-accounts.json'), 'utf8');
    assert.ok(!credentialsFile.includes('backup-private-password')); assert.ok(!credentialsFile.includes('ui-platform-token-'));
    const switched = await window.evaluate(() => window.runtime.state());
    assert.ok(!JSON.stringify(switched).includes('ui-platform-token-')); assert.ok(!JSON.stringify(switched).includes('ui-service-token-'));
    assert.equal(switched.platforms.filter(item => item.current).length, 1);
    assert.equal(switched.currentPlatform.id, target.id);
    assert.equal(switched.settings.server, `http://127.0.0.1:${port}/api`);
    assert.equal(switched.executorServer, platformUrl);
    const properties = await fs.readFile(path.join(workPath, 'application.properties'), 'utf8');
    assert.ok(properties.includes(`rpa.server=${platformUrl}`)); assert.ok(properties.includes('rpa.token=ui-platform-token-backup-user'));
    assert.ok(!properties.includes('ui-service-token-'));
    runtimeStatus = 1; await window.click('[data-action="refresh-platforms"]');
    await window.waitForFunction(() => document.querySelector('#hero-title').textContent === '正在执行任务');
    await window.click('.account-button');
    assert.equal(await window.locator('#backend-switch-submit').isDisabled(), true);
    await window.click('[data-action="close-backend-switch"]');
    assert.equal(await window.locator('.hero-actions [data-action="start"]').isDisabled(), true);
    assert.equal(await window.locator('.hero-actions [data-action="restart"]').isDisabled(), true);
    runtimeStatus = 0; await window.click('[data-action="refresh-platforms"]');
    await window.waitForFunction(() => document.querySelector('#hero-title').textContent === '机器人已就绪');
    await window.click('[data-page="settings"]');
    await window.click('[data-settings-tab="general"]');
    assert.match(await window.locator('#current-backend-summary').innerText(), /backup-user.*已登录/);
    assert.equal(await window.locator('[data-action="add-current-backend"]').isVisible(), false);
    assert.equal(await window.locator('[name="server"], [data-action="service-login"], [data-action="service-logout"]').count(), 0);
    await window.click('[data-page="components"]');
    await window.click('.client-service-settings summary');
    assert.equal(await window.locator('[name="server"]').inputValue(), `http://127.0.0.1:${port}/api`);
    await window.click('[data-action="service-logout"]');
    await window.waitForFunction(() => !state.serviceAuthenticated && !state.busy);
    const disconnected = await window.evaluate(() => window.runtime.state());
    assert.equal(disconnected.authenticated, true); assert.equal(disconnected.status, 'Runnable');
    await window.click('[data-action="service-login"]');
    await window.fill('#login-form [name="username"]', 'management'); await window.fill('#login-form [name="password"]', 'management-password');
    await window.click('#login-submit'); await window.waitForFunction(() => !document.querySelector('#login-dialog').open);
    await window.click('[data-page="components"]');
    assert.equal(await window.locator('#component-table tr').count(), 12);
    assert.equal(await window.locator('[data-settings-tab="nginx"]').count(),0);
    assert.equal(await window.evaluate(()=>typeof window.runtime.nginxControl),'undefined');
    await window.click('[data-page="tools"]');
    await window.click('[data-action="resetEnvironment"]');
    await window.waitForFunction(() => document.querySelector('#confirm-dialog').open);
    assert.equal(await window.locator('#confirm-title').innerText(), '重置运行环境');
    assert.match(await window.locator('#confirm-message').innerText(), /db、cache、file、logs/);
    await window.click('#confirm-dialog [value="cancel"]');
    assert.ok(!(await window.locator('main').innerText()).includes('设备变更'));
    assert.ok(!(await window.locator('main').innerText()).includes('绑定'));
    await window.click('[data-action="clearDriver"]');
    await window.waitForFunction(() => document.querySelector('#confirm-dialog').open);
    await window.click('#confirm-dialog [value="cancel"]');
    assert.equal(await window.locator('#confirm-dialog').evaluate(node => node.open), false);
    const executorLog = path.join(workPath, 'logs', 'robot.log');
    const executorText = '2026-11-11 10:00:00.123 [main] INFO Executor ready\n2026-11-11 10:00:01.123 [main] ERROR Database connection failed\nCaused by: connection timed out\n';
    await fs.writeFile(executorLog, executorText);
    await window.click('[data-page="logs"]');
    await window.waitForFunction(() => document.querySelector('#log-summary').textContent.includes('robot.log'));
    await window.selectOption('#log-level', 'error');
    assert.match(await window.locator('#log-console').innerText(), /Caused by: connection timed out/);
    assert.doesNotMatch(await window.locator('#log-console').innerText(), /Executor ready/);
    await window.fill('#log-search', 'timed out');
    assert.equal(await window.locator('#log-console .log-line').count(), 1);
    const exported = path.join(temporary, 'exported.log');
    await application.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, exported);
    await window.click('[data-action="export-logs"]');
    await window.waitForFunction(() => document.querySelector('#toasts').textContent.includes('日志已导出'));
    assert.equal(await fs.readFile(exported, 'utf8'), executorText);
    await window.click('[data-action="pause-logs"]');
    assert.equal(await window.locator('#log-mode').innerText(), '已暂停');
    await window.selectOption('#log-level', 'all');
    await window.fill('#log-search', '');
    await fs.appendFile(executorLog, '2026-11-11 10:00:02.123 [main] INFO Executor resumed\n'.repeat(60));
    assert.doesNotMatch(await window.locator('#log-console').innerText(), /Executor resumed/);
    await window.click('[data-action="pause-logs"]');
    await window.waitForFunction(() => document.querySelector('#log-console').textContent.includes('Executor resumed'));
    const originalSize = await application.evaluate(({ BrowserWindow }) => {
      const appWindow = BrowserWindow.getAllWindows()[0];
      const size = appWindow.getSize();
      if (appWindow.isMaximized()) appWindow.unmaximize();
      if (appWindow.isMinimized()) appWindow.restore();
      appWindow.setSize(980, 700);
      return size;
    });
    await window.waitForFunction(() => innerHeight <= 700);
    const layout = await window.evaluate(() => {
      const main = document.querySelector('#content');
      const console = document.querySelector('#log-console');
      const footer = document.querySelector('.log-footer');
      return {
        outerOverflow: main.scrollHeight - main.clientHeight,
        innerOverflow: console.scrollHeight - console.clientHeight,
        footerVisible: footer.getBoundingClientRect().bottom <= main.getBoundingClientRect().bottom
      };
    });
    assert.ok(layout.outerOverflow <= 1 && layout.innerOverflow > 0 && layout.footerVisible, JSON.stringify(layout));
    await application.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), originalSize);
    await window.click('[data-source="runtime"]');
    await window.fill('#log-search', '登录');
    await window.waitForFunction(() => document.querySelector('#log-console').textContent.includes('登录成功'));
    assert.match(await window.locator('#log-summary').innerText(), /runtime\.log/);
    await window.click('[data-page="overview"]');
    await window.locator('#toasts').evaluate(node => node.replaceChildren());
    const footer = await window.locator('.statusbar').boundingBox();
    assert.ok(footer.y + footer.height <= (await window.evaluate(() => innerHeight)) + 1);
    if (captureScreenshots) {
      await window.screenshot({ path: path.resolve('artifacts/overview.png') });
      await window.click('[data-page="components"]'); await window.screenshot({ path: path.resolve('artifacts/components.png') });
      await window.click('[data-page="settings"]'); await window.click('[data-settings-tab="general"]'); await window.screenshot({ path: path.resolve('artifacts/settings.png') });
      await window.click('[data-page="settings"]'); await window.click('[data-settings-tab="backends"]'); await window.screenshot({ path: path.resolve('artifacts/rpa-backends.png') });
    }
    assert.ok(serviceRequests.every(call => !String(call.authorization).includes('ui-platform-token-')));
    assert.ok(platformRequests.every(url => /^\/api\/(oauth\/|api\/user\/current|robot\/usbKey\/usbAccountPage|robot\/device\/list|policy\/sys\/dict\/getDictByKey)/.test(url)));
    assert.deepEqual(errors, []);
    console.log('Electron 界面验证通过：已移除Nginx入口、后台服务代理设置、UKey列表查询与筛选、管理服务与执行器平台独立、凭据隔离、多账号切换、运行状态与更新入口。');
  } catch (error) {
    const window = application?.windows()[0];
    if (window) {
      const diagnostic = await window.evaluate(async () => ({
        accountText: document.querySelector('.account-button [data-field="account"]')?.textContent,
        frontendAccount: typeof state !== 'undefined' ? state.currentPlatform?.username : null,
        backendAccount: (await window.runtime.state()).currentPlatform?.username,
        recentEvents: (await window.runtime.state()).logs.slice(-5).map(item => item.message),
        pageErrors: document.querySelector('#page-error')?.textContent
      })).catch(() => null);
      console.error('UI diagnostic:', JSON.stringify({ errors, diagnostic }));
    }
    throw error;
  } finally {
    runtimeAlive = false;
    if (application) await application.close();
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    await new Promise(resolve => { platformServer.closeAllConnections(); platformServer.close(resolve); });
    await new Promise(resolve => { robotServer.closeAllConnections(); robotServer.close(resolve); });
    await fs.rm(temporary, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
