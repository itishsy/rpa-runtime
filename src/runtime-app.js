'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { EventEmitter } = require('node:events');
const AdmZip = require('adm-zip');
const { Config } = require('./config');
const { Api } = require('./api');
const { Windows } = require('./windows');
const { Runtime, STATUS } = require('./runtime');
const { Updater, COMPONENTS, versionKey } = require('./updater');
const { Logger, safePath, exists, cleanup } = require('./files');
const { PlatformService, normalizeUrl } = require('./platform-service');
const { ServiceSession } = require('./service-session');
const { DebugTunnel, verifyFrpClient } = require('./debug-tunnel');
const { UkeyService } = require('./ukey-service');
const {retireLegacyNginx}=require('./retire-nginx');

const { CaManager } = require('./ca-manager');

const PLATFORM_KEYS = ['rpa.server', 'rpa.token', 'rpa.bot.token', 'rpa.runtime-platform-id', 'rpa.runtime-platform-username', 'rpa.ide-platform-id', 'rpa.ide-platform-username', 'custId', 'custName'];

class RuntimeApp extends EventEmitter {
  constructor({ userData, version, desktop, legacyRoot, config, api, windows, platforms, safeStorage, caAdapter }) {
    super(); Object.assign(this, { userData, version, desktop, legacyRoot, config, api, windows, platforms, safeStorage, caAdapter });
    this.authenticated = false; this.installed = false; this.busy = ''; this.progress = null;
    this.serviceAuthenticated = false;
    this.lastHeartbeat = null; this.connection = 'unknown'; this.lastError = ''; this.timers = [];
    this.stopped = false;
  }
  async init({ timers = true, autoConnect = true } = {}) {
    this.timersEnabled = timers;
    this.config ||= await new Config(this.userData, this.legacyRoot).init();
    this.config.safeStorage = this.safeStorage || this.desktop?.safeStorage;
    this.platforms ||= await new PlatformService({ userData: this.userData, safeStorage: this.safeStorage || this.desktop?.safeStorage }).init();
    this.serviceSession = await new ServiceSession(this.config, this.safeStorage || this.desktop?.safeStorage).init();
    if (!this.config.settings.activePlatformId && this.config.executorToken && !this.platforms.records.length) {
      const executorServer = this.config.get('rpa.server');
      const id = executorServer ? await this.platforms.importSession({ url: executorServer, username: this.config.get('rpa.runtime-platform-username', this.config.get('rpa.ide-platform-username')), token: this.config.executorToken }) : '';
      await this.config.save({ activePlatformId: id });
    }
    this.logger = new Logger(this.config.settings.workPath);
    this.logger.onChange = () => this.publish();
    this.api ||= new Api(this.config);
    this.windows ||= new Windows(this.config);
    this.ukey = await new UkeyService({ userData: this.userData, platforms: this.platforms }).init();
    await retireLegacyNginx({userData:this.userData,executable:this.desktop?.legacyNginx}).catch(error=>this.logger.warn(error.message));
    this.ca = await new CaManager({ userData: this.userData, adapter: this.caAdapter, download: this.desktop?.downloadCa, publish: () => this.publish(), log: message => this.logger.info('CA驱动：' + message) }).init();
    this.debugTunnel = new DebugTunnel(this.config, () => this.publish(), timers ? this.desktop?.frpc : null);
    this.runtime = new Runtime(this.config, this.api, this.windows, this.logger, () => {
      this.syncDebugTunnel();
      this.publish();
    });
    this.updater = new Updater(this.config, this.api, this.logger, this.version,
      progress => { this.progress = progress; this.publish(); },
      async source => { await this.desktop.installClient(source); });
    this.api.onUnauthorized = async () => {
      this.serviceAuthenticated = false; this.connection = 'offline';
      await this.serviceSession.clear();
      this.logger.warn('客户端服务端登录已失效，请在设置中重新登录'); this.publish();
    };
    await this.refreshInstalled();
    this.logger.info('RPA Runtime 已启动');
    this.agentControl=require('./agent-control').createAgentControl(this);
    if(timers)await this.agentControl.start().catch(error=>this.report(error));
    if (timers) this.startTimers();
    if (autoConnect) {
      this.restoreSessions().catch(error => this.report(error));
    }
    return this;
  }
  report(error) { this.lastError = error.message; this.logger.error(error.message); this.publish(); }
  publish() { if (this.runtime && this.updater) this.emit('state', this.snapshot()); }
  syncDebugTunnel() {
    this.debugTunnel.update(this.runtime.desired && ['Runnable', 'Running'].includes(this.runtime.status));
  }
  snapshot() {
    const { debugDatabasePasswordEncrypted, ...publicSettings } = this.config.settings;
    const platforms = this.platforms.list().map(item => ({ ...item, current: item.id === this.config.settings.activePlatformId,
      runtimeStatus: item.id === this.config.settings.activePlatformId ? this.runtime.status : 'Inactive' }));
    return {
      caDrivers: this.ca.list(), caRefreshing: !!this.caRefreshPromise, version: this.version, settings: { ...publicSettings, debugDatabaseHasPassword: !!debugDatabasePasswordEncrypted }, authenticated: this.authenticated,
      installed: this.installed, busy: this.busy, progress: this.progress,
      status: this.runtime.status, startedAt: this.runtime.startedAt, failures: this.runtime.failures,
      restarts: this.runtime.restarts, connection: this.connection, lastHeartbeat: this.lastHeartbeat,
      lastError: this.lastError, checkedAt: this.updater.checkedAt, clientReady: !!this.updater.clientPending,
      components: COMPONENTS.map(item => ({ name: item.name, title: item.title,
        version: item.kind === 'client' ? this.version : this.config.get(versionKey(item.name), '未安装'),
        available: this.updater.available.get(item.name)?.version || '', comment: this.updater.available.get(item.name)?.comment || '' })),
      logs: [...this.logger.recent], platforms, serviceAuthenticated: this.serviceAuthenticated,
      ukeyMounted: this.ukey.mounted(),
      serviceSession: this.serviceSession.summary(), executorServer: this.config.get('rpa.server'),
      currentPlatform: platforms.find(item => item.current) || null,
      executionMode:this.config.settings.executionMode,
      switchingPlatformId: this.switchingPlatformId || '',
      debugTunnelStatus: this.debugTunnel.status, debugTunnelAddress: this.debugTunnel.address
    };
  }
  async queryUkeys(filters = {}) {
    const platformId = this.config.settings.activePlatformId;
    if (!platformId) throw new Error('请先选择RPA云后台服务账号');
    return this.run('查询UKey', () => this.ukey.list(platformId, filters));
  }
  async operateUkey(platformId, id, action) {
    if (typeof platformId !== 'string' || !['string', 'number'].includes(typeof id)) throw Error('UKey标识无效');
    if (platformId !== this.config.settings.activePlatformId && !this.ukey.mounted().some(r => r.platformId === platformId && String(r.id) === String(id))) throw Error('云后台服务已变化，请重新查询');
    return this.run('操作UKey', async () => ({ message: await this.ukey.operate(platformId, id, action) }));
  }
  refreshCa() {
    if (this.caRefreshPromise) return this.caRefreshPromise;
    if (this.busy || this.stopped) return Promise.resolve(this.ca.list());
    const revision = this.operationRevision || 0;
    this.caRefreshPromise = this.ca.refresh({ isCurrent: () => !this.busy && !this.stopped && revision === (this.operationRevision || 0) })
      .finally(() => { this.caRefreshPromise = null; this.publish(); });
    this.publish();
    return this.caRefreshPromise;
  }
  async saveCaCatalog(input) { return this.run('保存CA驱动清单', async () => { await this.ca.save(input); return this.ca.refresh(); }); }
  async caOperate(id, action) {
    if (!['install', 'uninstall'].includes(action)) throw new Error('不支持的CA操作');
    return this.run(action === 'install' ? '安装CA驱动' : '卸载CA驱动', async () => {
      return this.ca.operate(id, action, progress => { this.progress = progress; this.publish(); });
    });
  }
  async refreshInstalled() {
    const root = this.config.settings.workPath;
    this.installed = (await Promise.all(['startup.bat', 'rpa-robot-0.0.1.jar', 'bin/java.exe'].map(async file => exists(await safePath(root, file))))).every(Boolean);
  }
  async run(label, operation) {
    if (this.stopped) throw new Error('RPA Runtime 正在退出');
    if (this.busy) throw new Error(`正在${this.busy}，请稍后再试`);
    this.operationRevision = (this.operationRevision || 0) + 1;
    this.busy = label; this.lastError = ''; this.publish();
    try { return await operation(); }
    catch (error) { this.report(error); throw error; }
    finally { this.busy = ''; this.progress = null; this.publish(); }
  }
  requireAuth() { if (!this.authenticated) throw new Error('请先在设置中配置RPA云后台服务，并通过右上角选择账号'); }
  requireServiceAuth() { if (!this.serviceAuthenticated) throw new Error('请先在「安装与更新」中登录客户端服务端'); }
  async restoreSessions() {
    if (this.config.settings.activePlatformId) await this.resume().catch(error => this.report(error));
    if (this.config.serviceToken) await this.resumeService().catch(error => this.report(error));
  }
  async resume() {
    return this.run('恢复登录', async () => {
      if (this.config.settings.activePlatformId) {
        return this.activatePlatform(this.config.settings.activePlatformId, { start: this.config.settings.autoStart });
      }
      throw new Error('请先通过右上角选择RPA云后台服务账号');
    });
  }
  async resumeService() {
    return this.run('恢复服务端登录', async () => {
      if (!this.config.serviceToken) throw new Error('请在「安装与更新」中登录客户端服务端');
      if (!this.config.settings.machineCode) throw new Error('请先填写机器码');
      const checked = await this.api.request('/robot/client/check', { query: { machineCode: this.config.settings.machineCode } });
      if (String(checked) !== '1') throw new Error('客户端服务端未通过本机设备认证');
      this.serviceAuthenticated = true; this.connection = 'online';
    });
  }
  async login({ username, password }) {
    return this.run('登录', async () => {
      if (!this.config.settings.machineCode) throw new Error('请先在设置中填写机器码');
      if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) throw new Error('请填写账号和密码');
      const token = await this.api.request('/oauth/token', { anonymous: true, query: { client_id: 'rpa_console', client_secret: '123', grant_type: 'password', username, password } });
      if (typeof token !== 'string' || !token || /\s/.test(token)) throw new Error('服务端未返回有效的登录凭据');
      const scoped = new Api({ settings: this.config.settings, serviceToken: token });
      const checked = await scoped.request('/robot/client/check', { query: { machineCode: this.config.settings.machineCode } });
      if (String(checked) !== '1') throw new Error('客户端服务端未通过本机设备认证');
      await this.serviceSession.set(token, username.trim());
      this.serviceAuthenticated = true; this.connection = 'online';
      this.logger.info('客户端服务端登录成功，设备认证通过');
    });
  }
  async logoutService() {
    return this.run('退出服务端登录', async () => {
      await this.serviceSession.clear(); this.serviceAuthenticated = false; this.connection = 'unknown'; this.lastHeartbeat = null;
      this.updater.available.clear(); this.updater.clientPending = null;
      this.logger.info('已退出客户端服务端登录');
    });
  }
  async logout() {
    return this.run('退出登录', async () => {
      await this.runtime.stop();
      await this.platforms.invalidate(this.config.settings.activePlatformId);
      await this.config.setProperties({ 'rpa.token': '', 'rpa.bot.token': '' });
      await this.config.save({ activePlatformId: '' });
      this.authenticated = false; this.logger.info('已退出执行器平台账号');
    });
  }
  async savePlatforms(input) {
    return this.run('保存平台配置', async () => {
      if (!Array.isArray(input)) throw new Error('平台配置格式错误');
      const activeId = this.config.settings.activePlatformId;
      const current = this.platforms.records.find(item => item.id === activeId);
      const next = input.find(item => item.id === activeId);
      const changesActive = current && (!next || normalizeUrl(next.url) !== current.url || next.username?.trim() !== current.username || next.password || next.clearPassword || next.proxyKey || next.connectionMode && next.connectionMode !== (current.connectionMode || 'direct') || next.authMode && next.authMode !== (current.authMode || 'platform'));
      if (changesActive && (this.runtime.desired || this.runtime.status !== 'Closed')) throw new Error('请先停止机器人，再修改或删除当前运行账号');
      for(const mounted of this.ukey.records){const old=this.platforms.records.find(p=>p.id===mounted.platformId);if(!old)continue;const replacement=input.find(p=>p.id===mounted.platformId);if(!replacement || normalizeUrl(replacement.url)!==old.url || (replacement.connectionMode || old.connectionMode || 'direct')!==(old.connectionMode || 'direct') || replacement.proxyKey || replacement.password || replacement.clearPassword || replacement.username?.trim()!==old.username)throw Error('请先断开该服务的UKey并完成清理，再修改或删除连接身份');}
      await this.platforms.save(input, { login: false });
      if (changesActive) {
        await this.config.save({ activePlatformId: '' });
        await this.config.setProperties({ 'rpa.token': '', 'rpa.bot.token': '', 'rpa.runtime-platform-id': '', 'rpa.runtime-platform-username': '', 'rpa.ide-platform-id': '', 'rpa.ide-platform-username': '', custId: '', custName: '' });
        this.authenticated = false;
      }
      const results = [];
      for (const record of this.platforms.records) {
        // Refreshing an inactive account must never rewrite a running robot's token.
        if (record.id === this.config.settings.activePlatformId || !record.passwordEncrypted && !record.tokenEncrypted && record.connectionMode!=='proxy') continue;
        try { await this.platforms.authenticate(record.id); results.push(`${record.name}：登录就绪`); }
        catch (error) { results.push(`${record.name}：${error.message}`); }
      }
      this.logger.info('平台配置已保存');
      return { platforms: this.platforms.list(), message: '平台配置已保存' + (results.length ? `。\n${results.join('\n')}` : '') };
    });
  }
  async removePlatform(id) {
    this.platforms.get(id);
    return this.savePlatforms(this.platforms.list().filter(item => item.id !== id));
  }
  async loginPlatform(id) {
    if (id === this.config.settings.activePlatformId) return this.switchPlatform(id);
    return this.run('登录平台账号', async () => {
      const result = await this.platforms.authenticate(id);
      this.logger.info(`平台账号登录就绪：${result.name}`);
      return this.platforms.list();
    });
  }
  async switchPlatform(id) {
    return this.run('切换平台', () => this.activatePlatform(id, { start: true }));
  }
  async refreshPlatformStatus() {
    return this.run('刷新运行状态', async () => { await this.pollPlatformRuntime(); return this.snapshot().platforms; });
  }
  async pollPlatformRuntime(isCurrent = () => true) {
    if (!this.config.settings.activePlatformId) return;
    try {
      const status = await this.runtime.probe();
      if (!isCurrent()) return;
      this.runtime.setStatus(status === 1 ? 'Running' : status === 0 ? 'Runnable' : 'New');
    } catch { if (isCurrent()) this.runtime.setStatus(this.runtime.desired ? 'RobotError' : 'Closed'); }
  }
  async activatePlatform(id, { start = true } = {}) {
    if (['Running', 'New', 'Upgrading'].includes(this.runtime.status)) throw new Error('机器人正在执行任务、启动或更新，暂时不能切换平台');
    this.platforms.get(id);
    this.switchingPlatformId = id; this.publish();
    const previous = { activePlatformId: this.config.settings.activePlatformId,
      properties: { ...this.config.properties }, authenticated: this.authenticated, desired: this.runtime.desired };
    let bindingStarted = false;
    try {
      const credentials = await this.platforms.authenticate(id);
      // Re-check immediately before replacing the currently running context.
      let localStatus = null;
      try { localStatus = await this.runtime.probe(); } catch {}
      if (localStatus === 1 || localStatus === 2) throw new Error('机器人当前不空闲，暂时不能切换平台');
      if (this.runtime.desired || this.runtime.status !== 'Closed' || localStatus !== null) await this.runtime.stop();
      bindingStarted = true;
      await this.config.save({ activePlatformId: id });
      await this.config.setProperties({
        'rpa.server': credentials.url, 'rpa.token': credentials.token, 'rpa.bot.token': credentials.token,
        'rpa.runtime-platform-id': id, 'rpa.runtime-platform-username': credentials.username,
        'rpa.ide-platform-id': id, 'rpa.ide-platform-username': credentials.username,
        custId: String(credentials.custId ?? ''), custName: String(credentials.custName || '')
      });
      await this.config.syncRuntime(); await this.refreshInstalled();
      this.authenticated = true;
      if (start && this.installed) await this.runtime.start({ waitForReady: true });
      this.runtime.restarts = 0;
      this.logger.info(`执行器平台登录成功：${credentials.name}（${credentials.username || '已有登录'}）`);
    } catch (error) {
      if (bindingStarted) {
        try {
          if (this.runtime.desired) await this.runtime.stop();
          await this.config.save({ activePlatformId: previous.activePlatformId });
          await this.config.setProperties(Object.fromEntries(PLATFORM_KEYS.map(key => [key, previous.properties[key] ?? null])));
          this.authenticated = previous.authenticated;
          if (previous.desired && previous.authenticated) await this.runtime.start({ waitForReady: true });
        } catch (restoreError) {
          this.runtime.setStatus('ClientError');
          throw new Error(`平台切换未完成，运行环境恢复失败，请检查配置和进程状态：${restoreError.message}`);
        }
      }
      throw error;
    } finally { this.switchingPlatformId = ''; this.publish(); }
  }
  async readDebugToken() {
    if (this.config.settings.executionMode !== 'debug') return '';
    await this.config.reload();
    return this.config.get('rpa.debug.access-token') || process.env.RPA_DEBUG_ACCESS_TOKEN || '';
  }
  async generateDebugCode() {
    return this.run('重新生成调试令牌', async () => {
      if (this.config.settings.executionMode !== 'debug') throw new Error('请先保存调试模式');
      if (this.runtime.status !== 'Closed' || this.runtime.desired) throw new Error('请先停止机器人，再生成调试码');
      const running = await this.runtime.probe().then(() => true, () => false);
      if (running) throw new Error('机器人仍在运行，请先停止机器人');
      const code = randomBytes(24).toString('base64url');
      await this.config.setProperties({
        'rpa.debug.access-token': code,
        'rpa.debug.temporary-token': null,
        'rpa.debug.temporary-token-expires-at': null
      });
      return code;
    });
  }
  async saveSettings(patch) {
    return this.run('保存设置', async () => {
      patch = { ...patch };
      // Saving the explicit development mode configures its backend database;
      // users must not have to enable a second, independent switch.
      if (patch.executionMode === 'development') patch.debugDatabaseEnabled = true;
      delete patch.executionModeSchema;
      delete patch.debugDatabasePasswordEncrypted;
      const password = patch.debugDatabasePassword;
      const clearPassword = patch.clearDebugDatabasePassword;
      delete patch.debugDatabasePassword; delete patch.clearDebugDatabasePassword; delete patch.debugDatabaseHasPassword;
      if (password !== undefined && (typeof password !== 'string' || /[\r\n\0]/.test(password) || password.length > 4096)) throw Error('开发数据库密码格式无效');
      if (password) {
        if (!this.config.safeStorage?.isEncryptionAvailable()) throw Error('系统凭据加密不可用，无法保存开发数据库密码');
        patch.debugDatabasePasswordEncrypted = this.config.safeStorage.encryptString(password).toString('base64');
      } else if (clearPassword) patch.debugDatabasePasswordEncrypted = '';
      if (patch.debugDatabaseUrl !== undefined) patch.debugDatabaseUrl = patch.debugDatabaseUrl.trim();
      if (patch.debugDatabaseUsername !== undefined) patch.debugDatabaseUsername = patch.debugDatabaseUsername.trim();
      if (typeof patch.debugTunnelHost === 'string') patch.debugTunnelHost = patch.debugTunnelHost.trim();
      if (patch.frpClientPath && patch.frpClientPath !== this.config.settings.frpClientPath) await verifyFrpClient(patch.frpClientPath);
      await this.config.reload();
      if(patch.agentControlEnabled&&String(this.config.get('rpa.debug.access-token')||process.env.RPA_DEBUG_ACCESS_TOKEN||'').length<16)throw Error('请先配置至少16位的调试令牌，再开启 Agent 接管');
      const critical = ['workPath', 'port'].some(key => key in patch && patch[key] !== this.config.settings[key]);
      const developmentChanged = ['executionMode','debugDatabaseEnabled','debugDatabaseUrl','debugDatabaseUsername','debugDatabasePasswordEncrypted','debugMountUkey'].some(key => key in patch && patch[key] !== this.config.settings[key]);
      if (developmentChanged) {
        if (this.runtime.desired || this.runtime.status !== 'Closed') throw Error('切换运行模式或开发数据库前，请先停止机器人');
        let alive = false; try { await this.runtime.probe(); alive = true; } catch {}
        if (alive) throw Error('机器人服务仍在运行，请先停止机器人，再修改开发数据库');
        patch.agentTakeover = null;
      }
      const serviceChanged = 'server' in patch && normalizeUrl(patch.server) !== this.config.settings.server;
      const machineChanged = 'machineCode' in patch && patch.machineCode !== this.config.settings.machineCode;
      if (critical && this.runtime.desired) throw new Error('修改工作目录或执行器端口前，请先停止机器人');
      const oldSettings = { ...this.config.settings };
      const { activePlatformId: _ignored, ...settingsPatch } = patch;
      await this.config.save({ ...settingsPatch, ...(critical ? { activePlatformId: '' } : {}) });
      try { await this.desktop.setLoginItem(this.config.settings.launchAtLogin); }
      catch (error) { await this.config.save(oldSettings); throw error; }
      this.logger.root = this.config.settings.workPath;
      if (critical) {
        this.authenticated = false;
        await this.config.setProperties({ 'rpa.token': '', 'rpa.bot.token': '' });
      }
      if (serviceChanged || machineChanged) {
        this.serviceAuthenticated = false; this.connection = 'unknown'; this.lastHeartbeat = null;
        this.updater.available.clear(); this.updater.clientPending = null;
        if (serviceChanged) await this.serviceSession.clear();
      }
      await this.config.syncRuntime(); await this.refreshInstalled();
      this.syncDebugTunnel();
      if (this.timersEnabled) this.startTimers();
      this.logger.info('设置已保存');
      if(this.agentControl&&('agentControlEnabled' in patch||'agentControlPort' in patch)){await this.agentControl.close();if(this.timersEnabled)await this.agentControl.start();}
    });
  }
  async install({ overwrite = false, launchAtLogin = true } = {}) {
    this.requireServiceAuth();
    return this.run('安装运行环境', async () => {
      if (this.runtime.desired) throw new Error('安装前请先停止机器人');
      await this.updater.installFiles(!!overwrite);
      await this.desktop.setLoginItem(!!launchAtLogin);
      await this.config.save({ launchAtLogin: !!launchAtLogin });
      await this.desktop.createShortcut();
      await this.refreshInstalled();
      if (this.authenticated && this.config.settings.autoStart) await this.runtime.start();
    });
  }
  async control(action, { waitForReady = false } = {}) {
    if(action==='production')return this.run('恢复生产模式',async()=>{this.requireAuth();let status;try{status=await this.runtime.probe()}catch(_){status=-1}if(status===1||status===2)throw Error('请先停止调试执行再恢复生产');await this.runtime.stop();await this.config.save({executionMode:'production',agentTakeover:null});await this.runtime.start();});
    if (action === 'resetEnvironment') {
      this.requireAuth();
      return this.run('重置运行环境', () => this.resetEnvironment());
    }
    if (!['start', 'stop', 'restart', 'clearDriver', 'cleandb'].includes(action)) throw new Error('不支持的机器人操作');
    if (action !== 'stop') this.requireAuth();
    return this.run(({ start: '启动机器人', stop: '停止机器人', restart: '重启机器人', clearDriver: '清理浏览器', cleandb: '清理数据库' })[action], () => this.executeControl(action, { waitForReady }));
  }
  async resetEnvironment() {
    const root = this.config.settings.workPath;
    const directories = ['db', 'cache', 'file', 'logs'];
    for (const directory of directories) await safePath(root, directory);

    await this.runtime.stop();
    await this.logger.queue;

    async function emptyDirectory(relative) {
      const directory = await safePath(root, relative);
      const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const entry of entries) {
        const child = path.join(relative, entry.name);
        if (entry.isSymbolicLink()) {
          // Remove the link itself. The parent was checked; never resolve the target.
          await fs.unlink(path.join(directory, entry.name));
        } else if (entry.isDirectory()) {
          await emptyDirectory(child);
          await fs.rmdir(await safePath(root, child));
        } else {
          await fs.unlink(await safePath(root, child));
        }
      }
    }

    for (const directory of directories) await emptyDirectory(directory);
    this.logger.recent = [];
  }
  async executeControl(action, { waitForReady = false } = {}) {
    if (['start', 'restart'].includes(action) && !this.installed) throw new Error('请先安装机器人运行环境');
    if (['start', 'stop', 'restart'].includes(action)) {
      if (action !== 'stop') this.runtime.restarts = 0;
      return this.runtime[action](action === 'start' ? { waitForReady } : undefined);
    }
    const wasRunning = this.runtime.desired;
    await this.runtime.stop();
    if (action === 'clearDriver') this.logger.info(`已清理 ${await this.windows.clearBrowsers()} 个浏览器或驱动进程`);
    else {
      const root = this.config.settings.workPath;
      const directory = await safePath(root, 'db');
      if (await exists(directory)) {
        for (const file of await fs.readdir(directory, { withFileTypes: true })) if (file.isFile()) await fs.unlink(await safePath(root, `db/${file.name}`));
      }
      this.logger.info('数据库目录中的文件已清理');
    }
    if (wasRunning) await this.runtime.start();
  }
  async checkUpdates() { this.requireServiceAuth(); return this.run('检查组件更新', () => this.updater.check()); }
  async applyUpdates() {
    this.requireServiceAuth();
    return this.run('更新组件', async () => {
      if (!this.updater.available.size) await this.updater.check();
      if (!this.updater.available.size) return;
      const previous = this.runtime.status;
      if (['Running', 'New'].includes(previous)) throw new Error('机器人正在执行任务或启动中，空闲后才能更新');
      const wasRunning = this.runtime.desired;
      // Re-probe immediately before stopping an idle robot to avoid applying updates mid-task.
      if (wasRunning && await this.runtime.probe() !== 0) throw new Error('机器人当前不空闲，稍后再更新');
      await this.runtime.stop(); this.runtime.setStatus('Upgrading');
      try {
        for (const item of this.updater.available.values()) await this.updater.apply(item);
        await this.refreshInstalled(); this.runtime.setStatus('Closed');
        if (wasRunning && !this.updater.clientPending) await this.runtime.start();
      } catch (error) { this.runtime.setStatus('UpgradeFailed'); throw error; }
    });
  }
  async installClient() {
    this.requireServiceAuth();
    return this.run('安装 RPA Runtime 更新', async () => {
      if (['Running', 'New'].includes(this.runtime.status)) throw new Error('机器人正在执行任务或启动中，暂时不能安装更新');
      if (this.runtime.desired && await this.runtime.probe() !== 0) throw new Error('机器人当前不空闲，暂时不能安装更新');
      await this.runtime.stop(); await this.updater.applyClient();
    });
  }
  async mountUsb() {
    this.requireAuth();
    return this.run('启动 U 盾工具', async () => {
      const file = this.config.settings.usbExecutable || await safePath(this.config.settings.workPath, 'usbclient/seebot.exe');
      if (path.extname(file).toLowerCase() !== '.exe' || !(await exists(file))) throw new Error('未找到 U 盾辅助程序，请检查设置中的路径');
      await this.windows.launch(file, true); this.logger.info('已启动 U 盾辅助程序');
    });
  }
  async uploadFile(relative) {
    this.requireServiceAuth();
    return this.run('上传诊断文件', () => this.sendFile(relative));
  }
  async sendFile(relative) {
    const root = this.config.settings.workPath;
    if (/\.(properties|init|json|pem|key|pfx|p12)$/i.test(relative)) throw new Error('不能上传配置、令牌或证书文件');
    const file = await safePath(root, relative);
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 100 * 1024 ** 2) throw new Error('只支持不超过 100 MB 的单个诊断文件');
    const target = await safePath(root, `cache/diagnostic-${Date.now()}.zip`);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      const zip = new AdmZip(); zip.addLocalFile(file); zip.writeZip(target);
      await this.api.upload(target); this.logger.info(`诊断文件已上传：${relative}`);
    } finally { await fs.rm(target, { force: true }); }
  }
  async remote(command) {
    const text = String(command).trim();
    this.logger.info(`收到服务端指令：${text.split('=')[0]}`);
    if (['start', 'stop', 'restart', 'clearDriver', 'cleandb'].includes(text)) return this.executeControl(text);
    if (text.startsWith('file=')) return this.sendFile(text.slice(5));
    throw new Error('服务端返回了不支持的指令');
  }
  async maintenance() {
    return this.run('清理历史文件', async () => {
      if (this.updater.clientPending) throw new Error('请先安装已下载的 RPA Runtime 更新');
      await this.logger.queue;
      const count = await cleanup(this.config.settings.workPath);
      this.logger.info(`历史文件清理完成，移除 ${count} 个过期文件`);
      return count;
    });
  }
  systemInfo() {
    const cpus = os.cpus();
    const total = cpus.reduce((sum, cpu) => sum + Object.values(cpu.times).reduce((a, b) => a + b, 0), 0);
    const idle = cpus.reduce((sum, cpu) => sum + cpu.times.idle, 0);
    const previous = this.cpuSample; this.cpuSample = { total, idle };
    const usage = previous && total > previous.total ? (1 - (idle - previous.idle) / (total - previous.total)) * 100 : 0;
    return `jar=${this.config.get('rpa.robot-version')},exe=${this.version},tpl=${this.config.get('rpa.tpl-version')};${cpus[0]?.model || 'CPU'},${cpus.length}处理器;${usage.toFixed(2)};${(os.totalmem() / 1024 ** 3).toFixed(2)} GB;${((1 - os.freemem() / os.totalmem()) * 100).toFixed(2)}`;
  }
  async pollLiveExecution() {
    if (this.busy || this.stopped || this.localStatusPending || this.localHealthPending || !['Runnable', 'Running'].includes(this.runtime.status)) return;
    const revision = this.operationRevision || 0;
    const healthRevision = this.localHealthRevision;
    this.localStatusPending = true;
    try {
      const value = await this.runtime.probe();
      if (this.busy || this.stopped || revision !== (this.operationRevision || 0) || healthRevision !== this.localHealthRevision) return;
      const status = value === 0 ? 'Runnable' : value === 1 ? 'Running' : null;
      if (status && status !== this.runtime.status) this.runtime.setStatus(status);
    } catch {
      // Health checks handle connection errors and restart requests at the configured interval.
    } finally { this.localStatusPending = false; }
  }
  async healthTick() {
    if (this.busy || this.stopped || this.healthPending) return;
    this.healthPending = true;
    const revision = this.operationRevision || 0;
    const isCurrent = () => !this.busy && !this.stopped && revision === (this.operationRevision || 0);
    try {
      this.localHealthPending = true;
      this.localHealthRevision = (this.localHealthRevision || 0) + 1;
      try {
        if (this.authenticated) await this.runtime.health({ isCurrent, recover: work => this.run('恢复机器人', work) });
        else if (this.config.settings.activePlatformId) await this.pollPlatformRuntime(isCurrent);
      } finally { this.localHealthPending = false; }
      if (!isCurrent()) return;
      if (!this.serviceAuthenticated) return;
      let command;
      try {
        command = await this.api.request('/robot/client/heartbeat', { query: { machineCode: this.config.settings.machineCode, status: STATUS[this.runtime.status], info: this.systemInfo() } });
      } catch (error) { if (isCurrent()) { this.connection = 'offline'; throw error; } return; }
      if (!isCurrent()) return;
      this.lastHeartbeat = new Date().toISOString(); this.connection = 'online';
      if (command && String(command) !== '0') await this.run('执行服务端指令', () => this.remote(command));
    } finally { this.healthPending = false; this.publish(); }
  }
  startTimers() {
    this.timers.forEach(clearInterval); this.timers = [];
    const every = (seconds, fn) => {
      const timer = setInterval(() => Promise.resolve(fn()).catch(() => {}), seconds * 1000); timer.unref?.(); this.timers.push(timer);
    };
    every(this.config.settings.healthSeconds, () => this.healthTick());
    every(2, () => this.pollLiveExecution());
    every(this.config.settings.updateSeconds, async () => {
      if (this.config.settings.executionMode !== 'production' || this.busy || !this.serviceAuthenticated || !this.config.settings.autoUpdate || ['New', 'Running', 'Upgrading'].includes(this.runtime.status)) return;
      if (this.updater.clientPending) return this.installClient();
      await this.checkUpdates();
      if (this.updater.available.size) {
        await this.applyUpdates();
        if (this.updater.clientPending && !['New', 'Running'].includes(this.runtime.status)) await this.installClient();
      }
      if (new Date().getHours() === 1 && !this.updater.clientPending && !this.busy) await this.maintenance();
    });
    every(30, async () => {
      if (this.busy) return;
      if (!this.serviceAuthenticated && this.config.serviceToken) await this.resumeService();
      if (this.busy) return;
      if (!this.authenticated && this.config.settings.activePlatformId && this.config.executorToken) await this.resume();
    });
  }
  async shutdown() {
    this.debugTunnel?.stop();
    await this.agentControl?.close();
    this.timers.forEach(clearInterval); this.timers = [];
    if (this.runtime.desired) await this.runtime.stop();
    await this.ukey?.shutdown();
    this.stopped = true;
    this.logger.info('RPA Runtime 已退出'); await this.logger.queue;
  }
}

module.exports = { RuntimeApp };
