'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { Config, atomicWrite } = require('../src/config');

async function fixture(t, overrides = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rpa-runtime-test-'));
  const beforeCleanup = [];
  t.after(async () => { for (const flush of beforeCleanup) await flush(); await fs.rm(directory, { recursive: true, force: true }); });
  const userData = path.join(directory, 'user');
  const settings = { workPath: path.join(directory, 'work'), machineCode: 'test-device', autoStart: false, launchAtLogin: false, autoUpdate: false, ...overrides };
  await atomicWrite(path.join(userData, 'settings.json'), JSON.stringify(settings));
  const config = await new Config(userData, path.join(directory, 'legacy')).init();
  return { directory, userData, config, beforeCleanup };
}
async function server(t, handler) {
  const requests = [];
  const service = http.createServer(async (req, res) => {
    const parts = []; for await (const part of req) parts.push(part);
    const call = { url: new URL(req.url, 'http://localhost'), method: req.method, headers: req.headers, body: Buffer.concat(parts) }; requests.push(call);
    const json = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ code: status, data })); };
    try { await handler(call, res, json); } catch (error) { json(error.message, 500); }
  });
  service.listen(0, '127.0.0.1'); await once(service, 'listening');
  t.after(() => new Promise(resolve => { service.closeAllConnections(); service.close(resolve); }));
  return { base: `http://127.0.0.1:${service.address().port}`, port: service.address().port, requests };
}
function fakeWindows() {
  return { starts: 0, stops: 0, clears: 0, async start() { this.starts++; }, async stop() { this.stops++; }, async clearBrowsers() { this.clears++; return 2; }, async launch() { return 123; } };
}
const fakeSafeStorage = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(`test-encrypted:${value}`), decryptString: value => value.toString().slice('test-encrypted:'.length) };
const desktop = () => ({ safeStorage: fakeSafeStorage, async setLoginItem() {}, async createShortcut() {}, async installClient() {} });
module.exports = { fixture, server, fakeWindows, desktop, fakeSafeStorage };
