'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { safePath, exists, extract } = require('./files');

const COMPONENTS = [
  { name: 'rpa-runtime', title: 'RPA Runtime', kind: 'client' },
  { name: 'rpa-robot', title: '机器人引擎', kind: 'jar', target: 'rpa-robot-0.0.1.jar' },
  { name: 'rpa-robot-hub', title: '机器人 Hub', kind: 'jar', target: 'rpa-robot-hub-0.0.1.jar' },
  ...['jre', 'tpl', 'python', 'chrome', 'chrome-plugins', 'opencv', '360SE', 'firefox', 'libs'].map(name => ({ name, title: ({ jre: 'Java 运行环境', tpl: '流程模板', python: 'Python', chrome: 'Chrome', 'chrome-plugins': '浏览器扩展', opencv: 'OpenCV', '360SE': '360 浏览器', firefox: 'Firefox', libs: '依赖库' })[name], kind: 'zip', target: /chrome|360|firefox/i.test(name) ? `browser/${name}` : name }))
];
const versionKey = name => `rpa.${name === 'rpa-runtime' ? 'runtime' : name.replace(/^rpa-/, '')}-version`;

class Updater {
  constructor(config, api, logger, version, progress, installClient) {
    Object.assign(this, { config, api, logger, version, progress, installClient });
    this.available = new Map(); this.checkedAt = null; this.clientPending = null;
  }
  async latest(component) {
    const local = component.kind === 'client' ? this.version : this.config.get(versionKey(component.name), '0.0.0');
    let data = await this.api.request(`/robot/client/latest/${encodeURIComponent(component.name)}`, { query: { version: local } });
    if (typeof data === 'string' && data.trim().startsWith('{')) data = JSON.parse(data);
    if (!data || typeof data !== 'object' || !data.version || data.version === local) return null;
    const numbers = value => /^v?(\d+(?:\.\d+){1,3})$/.exec(String(value))?.[1].split('.').map(Number);
    const remoteVersion = numbers(data.version), localVersion = numbers(local);
    if (remoteVersion && localVersion) {
      const difference = [0, 1, 2, 3].map(index => (remoteVersion[index] || 0) - (localVersion[index] || 0)).find(value => value !== 0);
      if (!difference || difference < 0) return null;
    }
    if (!/^[\w.+-]{1,100}$/.test(data.version)) throw new Error('服务端组件版本号格式无效');
    if (typeof data.fileName !== 'string' || /[\\/]/.test(data.fileName) || !data.fileUrl) throw new Error(`${component.title} 更新信息缺少文件名或下载地址`);
    const ext = path.extname(data.fileName).toLowerCase();
    if (ext !== ({ client: '.exe', zip: '.zip', jar: '.jar' })[component.kind]) throw new Error(`${component.title} 更新文件格式不正确`);
    if (component.kind === 'client' && !/^rpa-runtime[-.]/i.test(data.fileName)) throw new Error('RPA Runtime 只接受 rpa-runtime 安装包');
    return { ...component, version: data.version, fileName: data.fileName, fileUrl: data.fileUrl, sha256: data.sha256, comment: data.comment || '' };
  }
  async check() {
    const next = new Map();
    let failures = 0;
    for (const component of COMPONENTS) {
      try { const update = await this.latest(component); if (update) next.set(component.name, update); }
      catch (error) {
        if (error.status === 401) throw error;
        if (error instanceof TypeError || ['AbortError', 'TimeoutError'].includes(error.name)) throw new Error('无法连接组件服务，请检查网络和服务器地址');
        // Existing backends may not yet publish the new Electron client component.
        if (!(component.kind === 'client' && error.status === 404)) { failures++; this.logger.warn(`${component.title} 检查失败：${error.message}`); }
      }
    }
    this.available = next;
    this.checkedAt = new Date().toISOString();
    if (failures === COMPONENTS.length) throw new Error('所有组件版本检查失败，请检查服务端连接');
    this.logger.info(`版本检查完成，可更新 ${next.size} 个组件${failures ? `，${failures} 个组件检查失败` : ''}`);
    return [...next.values()];
  }
  async download(item) {
    const relative = `upgrade/${item.name}/${item.version}/${item.fileName}`;
    const target = await safePath(this.config.settings.workPath, relative);
    this.progress({ stage: 'download', component: item.title, received: 0, total: 0 });
    await this.api.download(item.fileUrl, target, { sha256: item.sha256, onProgress: bytes => this.progress({ stage: 'download', component: item.title, ...bytes }) });
    return target;
  }
  async apply(item) {
    const source = await this.download(item);
    if (item.kind === 'client') {
      this.clientPending = { item, source };
      this.available.delete(item.name);
      this.logger.info('RPA Runtime 安装包已下载，等待安装');
      return;
    }
    this.progress({ stage: 'install', component: item.title });
    const root = this.config.settings.workPath;
    const stage = await safePath(root, `upgrade/.stage-${crypto.randomUUID()}`);
    const commit = () => this.config.setProperties({ [versionKey(item.name)]: item.version });
    try {
      if (item.kind === 'jar') {
        await fs.mkdir(stage, { recursive: true });
        await fs.copyFile(source, path.join(stage, item.target));
        await this.swap([{ from: path.join(stage, item.target), to: await safePath(root, item.target) }], commit);
      } else {
        await extract(source, stage);
        if (item.name === 'jre') {
          if (!(await exists(path.join(stage, 'bin', 'java.exe'))) || !(await exists(path.join(stage, 'lib')))) throw new Error('JRE 更新包应包含 bin/java.exe 和 lib 目录');
          await this.swap([
            { from: path.join(stage, 'bin'), to: await safePath(root, 'bin') },
            { from: path.join(stage, 'lib'), to: await safePath(root, 'lib') }
          ], commit);
        } else await this.swap([{ from: stage, to: await safePath(root, item.target) }], commit);
      }
      this.available.delete(item.name);
      this.logger.info(`${item.title} 已更新至 ${item.version}`);
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
  }
  async swap(entries, commit = async () => {}) {
    const records = [];
    try {
      for (const entry of entries) {
        const backup = `${entry.to}.backup-${crypto.randomUUID()}`;
        await fs.mkdir(path.dirname(entry.to), { recursive: true });
        const existed = await exists(entry.to);
        if (existed) await fs.rename(entry.to, backup);
        const record = { ...entry, backup, existed, installed: false }; records.push(record);
        await fs.rename(entry.from, entry.to); record.installed = true;
      }
      await commit();
    } catch (error) {
      for (const record of records.reverse()) {
        if (record.installed) await fs.rm(record.to, { recursive: true, force: true });
        if (record.existed) await fs.rename(record.backup, record.to);
      }
      throw error;
    }
    for (const record of records) if (record.existed) await fs.rm(record.backup, { recursive: true, force: true });
  }
  async applyClient() {
    if (!this.clientPending || !(await exists(this.clientPending.source))) throw new Error('尚无下载完成的 RPA Runtime 安装包');
    await this.installClient(this.clientPending.source);
  }
  async installFiles(overwrite) {
    const root = this.config.settings.workPath;
    const data = await this.api.request('/robot/client/install/dirs');
    const files = Array.isArray(data) ? data : String(data).split(',').map(value => value.trim()).filter(Boolean);
    if (!files.length) throw new Error('服务端未返回安装文件清单');
    for (const name of files) {
      const target = await safePath(root, name);
      // The Electron package replaces the legacy shell. Never install or launch its EXE.
      if (/^(?:robot|rpa-client)\.exe$/i.test(path.basename(name)) || path.basename(name) === 'application.properties') continue;
      const extension = path.extname(name).toLowerCase();
      if (!extension) { await fs.mkdir(target, { recursive: true }); continue; }
      const unpacked = extension === '.zip' ? await safePath(root, name.slice(0, -4)) : target;
      if (!overwrite && await exists(unpacked)) continue;
      const url = this.api.url(`/robot/download/${name.split(/[\\/]/).map(encodeURIComponent).join('/')}`).href;
      const staged = await safePath(root, `upgrade/install-${crypto.randomUUID()}/${path.basename(name)}`);
      this.progress({ stage: 'download', component: name });
      try {
        await this.api.download(url, staged, { onProgress: bytes => this.progress({ stage: 'download', component: name, ...bytes }) });
        if (extension === '.zip') {
          const stage = `${staged}.unpacked`;
          try { await extract(staged, stage); await this.swap([{ from: stage, to: unpacked }]); }
          finally { await fs.rm(stage, { recursive: true, force: true }); }
        } else await this.swap([{ from: staged, to: target }]);
      } finally { await fs.rm(path.dirname(staged), { recursive: true, force: true }); }
    }
    for (const component of COMPONENTS.filter(item => item.kind !== 'client')) {
      const update = await this.latest(component);
      if (update) await this.apply(update);
    }
    if (!(await exists(await safePath(root, 'startup.bat'))) || !(await exists(await safePath(root, 'rpa-robot-0.0.1.jar')))) throw new Error('安装文件不完整：缺少 startup.bat 或机器人 JAR');
    await this.config.syncRuntime();
    const registered = await this.api.request('/robot/client/check', { query: { machineCode: this.config.settings.machineCode } });
    if (String(registered) !== '1') throw new Error('客户端安装登记失败');
    this.logger.info('机器人运行环境安装完成');
  }
}

module.exports = { Updater, COMPONENTS, versionKey };
