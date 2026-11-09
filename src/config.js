'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function read(file, fallback = '') {
  try { return (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '').trim(); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

// Java properties values may contain '=' and escaped Windows paths.
function parseProperties(text) {
  const result = {};
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (/^\s*[#!]/.test(line) || !line.trim()) continue;
    const index = line.indexOf('=');
    if (index > 0) result[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return result;
}

async function atomicWrite(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try { await fs.writeFile(temporary, text, 'utf8'); await fs.rename(temporary, file); }
  finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

class Config {
  constructor(userData, legacyRoot = 'C:\\Program Files\\rpa') {
    this.file = path.join(userData, 'settings.json');
    this.legacyRoot = legacyRoot;
    this.properties = {};
    this.writeQueue = Promise.resolve();
  }

  async init() {
    const raw = await read(this.file, '{}');
    const saved = JSON.parse(raw);
    const legacyWork = await read(path.join(this.legacyRoot, 'workpath.init'));
    const legacyServer = await read(path.join(this.legacyRoot, 'server.init'));
    const machineCode = await read(path.join(this.legacyRoot, 'rpa.init'));
    this.settings = {
      server: legacyServer || 'http://121.8.131.54:8072/api',
      workPath: legacyWork || 'D:\\seebon\\rpa',
      machineCode: machineCode || '', activePlatformId: '', port: 9090, autoStart: true,
      executionMode:'production',agentControlEnabled:false,agentControlPort:19090,agentTakeover:null,
      autoUpdate: true, launchAtLogin: true, closeToTray: true,
      runAsAdmin: false, healthSeconds: 10, updateSeconds: 60,
      failureThreshold: 21, maxRestarts: 20, usbExecutable: '', ...saved
    };
    this.validate(this.settings);
    await this.reload();
    await atomicWrite(this.file, JSON.stringify(this.settings, null, 2));
    return this;
  }

  validate(value) {
    const url = new URL(value.server);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('服务器地址必须是 HTTP(S) 地址，不能包含凭证、查询参数或片段');
    if (!path.isAbsolute(value.workPath) || path.parse(value.workPath).root === path.resolve(value.workPath)) throw new Error('请选择磁盘根目录下的独立工作文件夹');
    if (/[\r\n\0"&|<>^%!]/.test(value.workPath)) throw new Error('工作目录包含不支持的命令字符');
    if (!Number.isInteger(value.port) || value.port < 1024 || value.port > 65535) throw new Error('本机端口应为 1024–65535 的整数');
    if(!['production','debug'].includes(value.executionMode)||typeof value.agentControlEnabled!=='boolean'||!Number.isInteger(value.agentControlPort)||value.agentControlPort<1024||value.agentControlPort>65535||value.agentControlPort===value.port)throw Error('Agent 接管端口或运行模式无效');
    if (!/^[\w.:-]{0,128}$/.test(value.machineCode)) throw new Error('机器码只能包含字母、数字、点、冒号、连字符和下划线');
    if (typeof value.activePlatformId !== 'string' || value.activePlatformId.length > 128) throw new Error('当前平台标识无效');
    if (typeof value.usbExecutable !== 'string' || (value.usbExecutable && (!path.isAbsolute(value.usbExecutable) || path.extname(value.usbExecutable).toLowerCase() !== '.exe'))) throw new Error('U 盾辅助程序应为 EXE 的绝对路径');
    for (const [key, min, max] of [['healthSeconds', 5, 300], ['updateSeconds', 30, 86400], ['failureThreshold', 1, 100], ['maxRestarts', 0, 100]]) {
      if (!Number.isInteger(value[key]) || value[key] < min || value[key] > max) throw new Error(`${key} 超出允许范围 ${min}–${max}`);
    }
    for (const key of ['autoStart', 'autoUpdate', 'launchAtLogin', 'closeToTray', 'runAsAdmin']) if (typeof value[key] !== 'boolean') throw new Error(`${key} 必须为布尔值`);
  }

  get propertiesFile() { return path.join(this.settings.workPath, 'application.properties'); }
  get executorToken() { return this.properties['rpa.token'] || ''; }
  get token() { return this.executorToken; }
  get serviceToken() { return this.serviceCredentials?.server === this.settings.server ? this.serviceCredentials.token : ''; }
  set serviceToken(token) { this.serviceCredentials = { server: this.settings.server, token }; }
  get(key, fallback = '') { return this.properties[key] ?? fallback; }
  async reload() { this.properties = parseProperties(await read(this.propertiesFile)); }

  async save(patch) {
    const allowed = Object.keys(this.settings);
    for (const key of Object.keys(patch)) if (!allowed.includes(key)) throw new Error(`不支持的设置：${key}`);
    const next = { ...this.settings, ...patch };
    next.server = next.server.replace(/\/+$/, '');
    next.workPath = path.resolve(next.workPath);
    this.validate(next);
    await atomicWrite(this.file, JSON.stringify(next, null, 2));
    this.settings = next;
    await this.reload();
  }

  async setProperties(patch) {
    const operation = async () => {
      await this.reload();
      const next = { ...this.properties, ...patch };
      for (const [key, value] of Object.entries(next)) if (value === null) delete next[key];
      for (const [key, value] of Object.entries(next)) {
        if (/[\r\n=]/.test(key) || /[\r\n]/.test(String(value))) throw new Error('配置项不能包含换行符');
      }
      await atomicWrite(this.propertiesFile, Object.entries(next).map(([key, value]) => `${key}=${value}`).join('\r\n') + '\r\n');
      this.properties = next;
    };
    const task = this.writeQueue.then(operation);
    this.writeQueue = task.catch(() => {});
    return task;
  }

  async syncRuntime() {
    const s = this.settings;
    const escaped = value => value.replace(/\\/g, '\\\\');
    await this.setProperties({
      'server.port': String(s.port),
      'rpa.work-path': escaped(s.workPath), 'developer.auto.sync': s.executionMode==='debug'?'off':'on', 'developer.auto.task': s.executionMode==='debug'?'off':'on',
      ...(process.env.RPA_DEBUG_ACCESS_TOKEN?{'rpa.debug.access-token':process.env.RPA_DEBUG_ACCESS_TOKEN}:{}),
      'rpa.use-hub': this.get('rpa.use-hub', '2'),
      'rpa.python-path': this.get('rpa.python-path', escaped(path.join(s.workPath, 'python', 'python.exe'))),
      'rpa.bin360': this.get('rpa.bin360', escaped(path.join(s.workPath, 'browser', '360SE', '360se.exe'))),
      'rpa.binFirefox': this.get('rpa.binFirefox', escaped(path.join(s.workPath, 'browser', 'firefox', 'App', 'Firefox64', 'firefox.exe')))
    });
  }
}

module.exports = { Config, read, atomicWrite, parseProperties };
