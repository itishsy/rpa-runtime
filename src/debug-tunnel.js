'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const REMOTE_PORT = 19091;

async function verifyFrpClient(file) {
  if (typeof file !== 'string' || !/^[a-z]:[\\/]/i.test(file) || /[\r\n\0]/.test(file)
      || path.basename(file).toLowerCase() !== 'frpc.exe') {
    throw Error('请选择本地磁盘上的 frpc.exe');
  }
  const contents = await fs.open(file, 'r').then(async handle => {
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== 14800384) throw Error('FRP 客户端文件大小不符');
      return await handle.readFile();
    } finally { await handle.close(); }
  }).catch(() => { throw Error('无法读取 FRP 客户端，或文件与官方 v0.55.1 Windows x64 版本不符'); });
  if (createHash('sha256').update(contents).digest('hex') !== 'e45e1eff99bacf90d595cefa07bd0aa7d805b1a4c3b32b7406b77b3a3a689301') {
    throw Error('FRP 客户端 SHA-256 校验失败，请选择官方 v0.55.1 Windows x64 版本');
  }
}

function createDebugGateway(port, getToken) {
  const sockets = new Set();
  const server = http.createServer((request, response) => {
    const deny = (status, message) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ message }));
    };
    const route = (request.url || '').split('?')[0];
    const statusRoute = route === '/api/robot/start/status' && ['GET', 'POST'].includes(request.method);
    const accountRoute = route === '/api/robot/task/listAllTask' && request.method === 'POST';
    const debugRoute = request.method === 'POST' && /^\/api\/robot\/debug\/runs(?:\/active\/cancel|\/[a-zA-Z0-9_-]+\/continue)?$/.test(route);
    if (!statusRoute && !accountRoute && !debugRoute) return deny(404, '接口未开放');
    const expected = Buffer.from(getToken());
    const supplied = Buffer.from(request.headers['x-rpa-debug-token'] || '');
    if (!statusRoute && (expected.length < 16 || expected.length !== supplied.length || !timingSafeEqual(expected, supplied))) {
      return deny(401, '调试令牌无效');
    }

    const headers = {};
    for (const name of ['content-type', 'content-length', 'x-rpa-debug-token']) {
      if (request.headers[name] !== undefined) headers[name] = request.headers[name];
    }
    const local = http.request({ hostname: '127.0.0.1', port, path: request.url, method: request.method, headers }, result => {
      response.writeHead(result.statusCode, { 'Content-Type': result.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' });
      result.on('error', () => response.destroy());
      result.pipe(response);
    });
    local.setTimeout(30 * 60 * 1000, () => local.destroy());
    local.on('error', () => { if (!response.headersSent) deny(502, '本机执行器不可用'); else response.destroy(); });
    response.on('close', () => local.destroy());
    request.on('error', () => local.destroy());
    request.pipe(local);
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.destroyConnections = () => { for (const socket of sockets) socket.destroy(); };
  return server;
}

class DebugTunnel {
  constructor(config, changed, executable) {
    Object.assign(this, { config, changed, executable });
    this.status = 'off';
  }

  setStatus(status) { this.status = status; this.changed(); }

  get address() { return `http://${this.config.settings.debugTunnelHost}:${REMOTE_PORT}`; }

  update(ready) {
    const s = this.config.settings;
    const wanted = this.executable && ready && s.executionMode === 'debug' && s.debugTunnelEnabled;
    const key = wanted ? JSON.stringify([s.debugTunnelHost, s.debugTunnelServerPort, s.port, s.workPath, s.frpClientPath]) : '';
    if (key === (this.key || '')) return;
    this.key = key;
    this.stop();
    if (!key) return;
    const session = {};
    this.session = session;
    this.setStatus('connecting');
    void this.start(session, { ...s }).catch(() => {
      if (this.session === session) this.fail();
    });
  }

  async start(session, s) {
    const token = () => this.config.get('rpa.debug.access-token');
    if (token().length < 16) throw Error('调试令牌未配置');
    const executable = s.frpClientPath || this.executable;
    try {
      if (s.frpClientPath) await verifyFrpClient(executable);
      else if (!(await fs.stat(executable)).isFile()) throw Error('找不到 FRP 客户端');
    } catch {
      if (this.session === session) this.setStatus('client-error');
      return;
    }
    if (this.session !== session) return;
    const gateway = session.gateway = createDebugGateway(s.port, token);
    await new Promise((resolve, reject) => {
      gateway.once('error', reject);
      gateway.listen(0, '127.0.0.1', resolve);
    });
    if (this.session !== session) { gateway.close(); return; }
    const configFile = path.join(os.tmpdir(), `rpa-frpc-${randomUUID()}.toml`);
    const frpToken = process.env.RPA_FRP_AUTH_TOKEN;
    await fs.writeFile(configFile, [
      `serverAddr = ${JSON.stringify(s.debugTunnelHost)}`,
      `serverPort = ${s.debugTunnelServerPort}`,
      'transport.tls.enable = true',
      ...(frpToken ? [`auth.token = ${JSON.stringify(frpToken)}`] : []),
      '[[proxies]]', `name = "rpa-dsl-${randomUUID()}"`, 'type = "tcp"', 'localIP = "127.0.0.1"',
      `localPort = ${gateway.address().port}`, `remotePort = ${REMOTE_PORT}`, ''
    ].join('\n'), { flag: 'wx' });
    if (this.session !== session) { await fs.unlink(configFile); return; }
    session.configFile = configFile;
    const child = session.child = spawn(executable, ['-c', configFile], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const failed = () => { if (this.session === session) this.fail(); };
    child.once('error', failed);
    child.once('exit', failed);
    let pending = '';
    child.stdout.on('data', chunk => {
      if (this.session !== session) return;
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop().slice(-2048);
      for (const line of lines) {
        if (/start proxy success/i.test(line)) this.setStatus('ready');
        else if (/start error/i.test(line)) { failed(); return; }
        else if (/try to reconnect|control.*closed/i.test(line)) this.setStatus('connecting');
      }
    });
    child.stderr.resume();
  }

  fail() { this.stop(); this.setStatus('error'); }

  stop() {
    const session = this.session;
    this.session = null;
    if (session) {
      session.child?.kill();
      session.gateway?.destroyConnections();
      session.gateway?.close();
      if (session.configFile) void fs.unlink(session.configFile).catch(() => {});
    }
    if (this.status !== 'off') this.setStatus('off');
  }
}

module.exports = { DebugTunnel, createDebugGateway, verifyFrpClient };
