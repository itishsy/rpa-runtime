'use strict';

const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const crypto = require('node:crypto');
const path = require('node:path');

class ApiError extends Error { constructor(message, status = 0) { super(message); this.status = status; } }

function unwrap(text) {
  if (!text.trim()) return '';
  let data;
  try { data = JSON.parse(text); } catch { return text; }
  if (data && typeof data === 'object' && 'access_token' in data) return data.access_token;
  if (data && typeof data === 'object' && 'code' in data) {
    if (Number(data.code) !== 200) throw new ApiError(String(data.message || data.msg || '接口返回失败'), Number(data.code));
    return data.data ?? '';
  }
  return data;
}

class Api {
  constructor(config) { this.config = config; this.onUnauthorized = async () => {}; }
  url(endpoint, query = {}, local = false) {
    const base = local ? `http://127.0.0.1:${this.config.settings.port}` : this.config.settings.server;
    const url = new URL(base.replace(/\/+$/, '') + endpoint);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    return url;
  }
  async request(endpoint, { query, body, local = false, anonymous = false } = {}) {
    const token = local ? this.config.executorToken : this.config.serviceToken;
    const response = await fetch(this.url(endpoint, query, local), {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(!anonymous && token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(local ? 5000 : 30000), redirect: 'error'
    });
    const text = await response.text();
    if (!response.ok) {
      if (response.status === 401 && !local && !anonymous) await this.onUnauthorized();
      throw new ApiError(response.status === 401 ? '登录已失效，请重新登录' : `请求失败（HTTP ${response.status}）`, response.status);
    }
    try { return unwrap(text); }
    catch (error) { if (error.status === 401 && !local && !anonymous) await this.onUnauthorized(); throw error; }
  }

  async download(urlString, destination, { sha256, onProgress = () => {} } = {}) {
    const url = new URL(urlString);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('下载地址必须是 HTTP(S) 地址');
    // Bearer credentials are only sent to our own API origin; OSS signed URLs use their query string.
    const ownOrigin = url.origin === new URL(this.config.settings.server).origin;
    const signed = [...url.searchParams.keys()].some(key => /security-token|ossaccess|signature|credential/i.test(key));
    const headers = ownOrigin && !signed && this.config.serviceToken ? { Authorization: `Bearer ${this.config.serviceToken}` } : {};
    const temporary = `${destination}.download`;
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(15 * 60 * 1000), redirect: ownOrigin && !signed ? 'error' : 'follow' });
      if (response.status === 401 && ownOrigin && !signed) await this.onUnauthorized();
      if (!response.ok || !response.body) throw new Error(`下载失败（HTTP ${response.status}）`);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      const total = Number(response.headers.get('content-length')) || 0;
      let received = 0, lastReport = 0;
      const hash = crypto.createHash('sha256');
      const stream = Readable.fromWeb(response.body);
      stream.on('data', chunk => {
        hash.update(chunk); received += chunk.length;
        if (Date.now() - lastReport > 200) { onProgress({ received, total }); lastReport = Date.now(); }
      });
      await pipeline(stream, createWriteStream(temporary));
      if (!received || (total && total !== received)) throw new Error('下载文件为空或不完整');
      const digest = hash.digest('hex');
      if (sha256 && digest.toLowerCase() !== String(sha256).toLowerCase()) throw new Error('更新包 SHA-256 校验失败');
      await fs.rename(temporary, destination);
      onProgress({ received, total: total || received });
      return { sha256: digest, size: received };
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
  }

  async upload(file) {
    // The legacy endpoint accepts multipart/form-data with field name 'file'.
    const boundary = `----rpa-${crypto.randomUUID()}`;
    const name = path.basename(file).replace(/["\r\n]/g, '_');
    const before = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/zip\r\n\r\n`);
    const after = Buffer.from(`\r\n--${boundary}--\r\n`);
    const size = (await fs.stat(file)).size;
    async function* body() { yield before; for await (const chunk of createReadStream(file)) yield chunk; yield after; }
    const response = await fetch(this.url('/robot/client/log'), {
      method: 'POST', body: Readable.from(body()), duplex: 'half',
      headers: { ...(this.config.serviceToken ? { Authorization: `Bearer ${this.config.serviceToken}` } : {}), 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(before.length + size + after.length) },
      signal: AbortSignal.timeout(120000), redirect: 'error'
    });
    if (response.status === 401) await this.onUnauthorized();
    if (!response.ok) throw new ApiError(`日志上传失败（HTTP ${response.status}）`, response.status);
    return unwrap(await response.text());
  }
}

module.exports = { Api, ApiError, unwrap };
