'use strict';

const path = require('node:path');
const { read, atomicWrite } = require('./config');

// Management-server credentials never enter the executor's properties file.
class ServiceSession {
  constructor(config, safeStorage) {
    this.config = config; this.safeStorage = safeStorage;
    this.file = path.join(path.dirname(config.file), 'service-session.json');
    this.username = '';
  }
  async init() {
    const saved = JSON.parse(await read(this.file, '{}'));
    if (saved.server === this.config.settings.server && saved.tokenEncrypted) {
      try {
        this.config.serviceToken = this.safeStorage.decryptString(Buffer.from(saved.tokenEncrypted, 'base64'));
        this.username = String(saved.username || '');
      } catch { this.config.serviceToken = ''; }
    }
    return this;
  }
  async set(token, username) {
    if (!this.safeStorage?.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，无法保存服务端登录凭据');
    await atomicWrite(this.file, JSON.stringify({ server: this.config.settings.server, username,
      tokenEncrypted: this.safeStorage.encryptString(token).toString('base64') }, null, 2));
    this.config.serviceToken = token; this.username = username;
  }
  async clear() {
    await atomicWrite(this.file, '{}'); this.config.serviceToken = ''; this.username = '';
  }
  summary() { return { username: this.username, hasToken: !!this.config.serviceToken }; }
}

module.exports = { ServiceSession };
