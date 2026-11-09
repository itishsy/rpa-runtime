'use strict';

// Ported from rpa-agent/src/services/platform-service.js: identical platform
// OAuth password protocol and Windows safeStorage credential format.
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { randomUUID, createCipheriv } = require('node:crypto');
const { read, atomicWrite } = require('./config');

const SAAS_URL = 'https://rpa.seebon.com/api';
function deploymentType(value, url) {
  if (value != null && !['saas', 'standalone'].includes(value)) throw new Error('服务方式必须选择 SaaS 或独立部署');
  return value || (url === SAAS_URL ? 'saas' : 'standalone');
}

function normalizeUrl(value) {
  const url = new URL(String(value).trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('平台 URL 必须是 HTTP(S) 地址，不能包含凭证、查询参数或片段');
  return url.toString().replace(/\/+$/, '');
}

function encryptLoginPassword(password) {
  const cipher = createCipheriv('aes-128-ecb', Buffer.from('1a2C9b8gh5ltvt0m'), null);
  return Buffer.concat([cipher.update(String(password), 'utf8'), cipher.final()]).toString('base64');
}

function requestForm(url, fields, { query = false } = {}) {
  return new Promise((resolve, reject) => {
    const encoded = new URLSearchParams(fields).toString();
    const target = query ? `${url}?${encoded}` : url;
    const body = query ? '' : encoded;
    const request = (target.startsWith('https:') ? https : http).request(target, {
      method: 'POST', timeout: 15000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
    }, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; if (Buffer.byteLength(text) > 1024 * 1024) request.destroy(new Error('平台认证响应过大')); });
      response.on('error', () => reject(new Error('平台认证响应读取失败')));
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const error = new Error(`平台认证失败（HTTP ${response.statusCode}）`); error.status = response.statusCode; reject(error); return;
        }
        try { resolve(JSON.parse(text)); } catch { reject(new Error('平台返回了无效的认证响应')); }
      });
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', () => reject(new Error('平台认证请求未完成，请检查网络或稍后重试')));
    request.end(body);
  });
}

class PlatformService {
  constructor({ userData, safeStorage, request = requestForm, now = Date.now }) {
    this.file = path.join(userData, 'platform-accounts.json');
    Object.assign(this, { safeStorage, request, now });
    this.records = []; this.errors = new Map(); this.queue = Promise.resolve();
  }
  async init() {
    this.records = JSON.parse(await read(this.file, '[]'));
    if (!Array.isArray(this.records)) throw new Error('平台配置格式错误');
    const ids = new Set();
    for (const record of this.records) {
      record.url = normalizeUrl(record.url);
      record.deploymentType = deploymentType(record.deploymentType, record.url);
      if (typeof record.id !== 'string' || !record.id || ids.has(record.id)) throw new Error('平台标识缺失或重复');
      ids.add(record.id);
    }
    return this;
  }
  encrypt(value) {
    if (!this.safeStorage?.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，无法保存平台密码或 Token');
    return this.safeStorage.encryptString(String(value)).toString('base64');
  }
  decrypt(value) {
    try { return this.safeStorage.decryptString(Buffer.from(value, 'base64')); }
    catch { throw new Error('无法解密平台凭据，请重新填写该账号的密码'); }
  }
  persist(records = this.records) {
    const content = JSON.stringify(records, null, 2);
    const task = this.queue.then(() => atomicWrite(this.file, content));
    this.queue = task.catch(() => {});
    return task;
  }
  get(id) {
    const record = this.records.find(item => item.id === id);
    if (!record) throw new Error('平台账号已删除，请重新选择');
    return record;
  }
  list() {
    return this.records.map(record => ({
      id: record.id, name: record.name, url: record.url, deploymentType: deploymentType(record.deploymentType, record.url), username: record.username || '',
      hasPassword: !!record.passwordEncrypted, customerName: String(record.custName || ''),
      expiresAt: record.expiresAt || null, lastVerifiedAt: record.lastVerifiedAt || null,
      status: this.errors.has(record.id) ? '登录失败' : !record.tokenEncrypted ? '未登录' : record.expiresAt && record.expiresAt <= this.now() + 60000 ? '待刷新' : record.lastVerifiedAt ? '已登录' : '待校验',
      error: this.errors.get(record.id) || ''
    }));
  }
  async save(input, { login = true } = {}) {
    if (!Array.isArray(input) || input.length > 50) throw new Error('平台配置应为列表，最多维护 50 个账号');
    const names = new Set(), usernames = new Set(), ids = new Set();
    const next = input.map(item => {
      if (!item || typeof item !== 'object') throw new Error('平台记录格式错误');
      if (item.password != null && typeof item.password !== 'string') throw new Error('平台密码格式错误');
      const previous = item.id ? this.records.find(record => record.id === item.id) : null;
      if (item.id && !previous) throw new Error('平台记录已变化，请刷新后再试');
      const name = String(item.name || '').trim(), username = String(item.username || '').trim();
      const mode = deploymentType(item.deploymentType ?? previous?.deploymentType, item.url || previous?.url);
      if (mode === 'standalone' && !String(item.url || '').trim()) throw new Error('独立部署必须填写服务地址');
      const url = normalizeUrl(String(item.url || '').trim() || SAAS_URL);
      if (!name || name.length > 100 || names.has(name)) throw new Error('平台名称不能为空或重复，长度不能超过 100 个字符');
      if ((!username && !(previous && !previous.username && previous.tokenEncrypted)) || username.length > 200 || username && usernames.has(username)) throw new Error('登录账号不能为空或重复');
      if (/[\r\n]/.test(username)) throw new Error('登录账号不能包含换行');
      names.add(name); if (username) usernames.add(username);
      const id = previous?.id || randomUUID();
      if (ids.has(id)) throw new Error('平台标识不能重复');
      ids.add(id);
      const authMode = item.authMode === 'console' ? 'console' : previous?.authMode === 'console' && !item.authMode ? 'console' : 'platform';
      const record = { ...previous, id, name, url, username, authMode, deploymentType: mode };
      if (item.password || item.clearPassword || previous && (previous.url !== url || previous.username !== username || (previous.authMode || 'platform') !== authMode)) {
        for (const key of ['tokenEncrypted', 'expiresAt', 'lastVerifiedAt', 'custId', 'custName']) delete record[key];
      }
      if (item.clearPassword) delete record.passwordEncrypted;
      if (item.password) record.passwordEncrypted = this.encrypt(item.password);
      return record;
    });
    await this.persist(next); this.records = next;
    for (const id of this.errors.keys()) if (!ids.has(id)) this.errors.delete(id);
    const results = [];
    if (login) {
      for (const record of next) {
        if (!record.passwordEncrypted && !record.tokenEncrypted) continue;
        try { await this.authenticate(record.id); results.push(`${record.name}：登录就绪`); }
        catch (error) { results.push(`${record.name}：${error.message}`); }
      }
    }
    return { platforms: this.list(), message: '平台配置已保存' + (results.length ? `。\n${results.join('\n')}` : '') };
  }
  async authenticate(id) {
    const record = this.get(id);
    try {
      const client = { client_id: record.authMode === 'console' ? 'rpa_console' : 'rpa', client_secret: '123' };
      if (record.tokenEncrypted && (!record.expiresAt || record.expiresAt > this.now() + 60000)) {
        const token = this.decrypt(record.tokenEncrypted);
        try {
          const response = await this.request(record.url + '/oauth/check_token', { ...client, token });
          const data = response?.data && typeof response.data === 'object' ? response.data : response;
          if (data && !data.error && data.active !== false && (!response.code || Number(response.code) === 200) && Number(data.exp) * 1000 > this.now() + 60000) {
            record.expiresAt = Number(data.exp) * 1000; record.lastVerifiedAt = this.now();
            await this.persist(); this.errors.delete(id); return { ...record, token };
          }
        } catch (error) { if (![400, 401, 403, 404, 405].includes(error.status)) throw error; }
      }
      delete record.tokenEncrypted; delete record.expiresAt; delete record.lastVerifiedAt;
      await this.persist();
      if (!record.passwordEncrypted) throw new Error('请补充该账号的登录密码');
      const password = this.decrypt(record.passwordEncrypted);
      const response = await this.request(record.url + '/oauth/token', {
        ...client, grant_type: 'password', username: record.username,
        password: record.authMode === 'console' ? password : encryptLoginPassword(password)
      }, { query: true });
      const data = response?.data && typeof response.data === 'object' ? response.data : response;
      if (!data?.access_token || data.error || response?.code && Number(response.code) !== 200) throw new Error('账号或密码不正确，平台未返回有效的登录凭证');
      if (record.authMode !== 'console' && (data.custId == null || !data.custName)) throw new Error('平台登录响应缺少客户信息');
      if (typeof data.access_token !== 'string' || /\s/.test(data.access_token)) throw new Error('平台返回了无效的登录凭证');
      record.tokenEncrypted = this.encrypt(data.access_token);
      record.expiresAt = Number(data.expires_in) > 0 ? this.now() + Number(data.expires_in) * 1000 : 0;
      record.lastVerifiedAt = this.now(); record.custId = data.custId ?? ''; record.custName = data.custName || '';
      await this.persist(); this.errors.delete(id);
      return { ...record, token: data.access_token };
    } catch (error) { this.errors.set(id, error.message); throw error; }
  }
  async invalidate(id) {
    const record = this.records.find(item => item.id === id);
    if (!record) return;
    delete record.tokenEncrypted; delete record.expiresAt; delete record.lastVerifiedAt;
    this.errors.set(id, '登录已失效，请重新登录'); await this.persist();
  }
  async importSession({ url, username, token }) {
    const existing = this.records.find(record => record.url === normalizeUrl(url) && record.username === username);
    if (existing) return existing.id;
    const id = randomUUID();
    const record = { id, name: this.records.some(item => item.name === '现有登录') ? `现有登录 ${this.records.length + 1}` : '现有登录', url: normalizeUrl(url), username: username || '', authMode: 'console', tokenEncrypted: this.encrypt(token) };
    await this.persist([...this.records, record]); this.records.push(record); return id;
  }
}

module.exports = { PlatformService, normalizeUrl, requestForm, encryptLoginPassword };
