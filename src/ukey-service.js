'use strict';

const path = require('node:path');
const { read, atomicWrite } = require('./config');
const native = require('./ukey-native');
const {ProxyBridges}=require('./proxy-bridge');
const fields = 'id appName companyName declareAccount declareSystem declareSystemName status userConnectionId userConnectionName leftoverTime hostName hostIpAddress busId daemonIpAddress daemonPort deviceIpAddress devicePort port hubType'.split(' ');
const publicRow = row => Object.fromEntries(fields.filter(k => row[k] != null).map(k => [k, row[k]]));

class UkeyService {
  constructor({ userData, platforms, request = native.requestJson, run = native.runUsbip,bridges=new ProxyBridges() }) {
    Object.assign(this, { platforms, request, run });
    this.file = path.join(userData, 'ukey-mounts.json');
    this.rows = new Map();
    this.bridges=bridges;
  }
  async init() {
    this.records = JSON.parse(await read(this.file, '[]'));
    if (!Array.isArray(this.records)) throw Error('UKey挂载记录格式错误');
    for (const record of this.records) if (record.state === '挂载中') record.state = '待清理';
    for(const record of this.records)if(record.proxyHost && record.attachAttempted){try{await this.bridge(record.platformId,record.row,record.proxyHost);}catch(error){record.state='待清理';record.error=error.message;}}
    return this;
  }
  persist() { return atomicWrite(this.file, JSON.stringify(this.records, null, 2)); }
  mounted() {
    return this.records.map(r => ({ platformId: r.platformId, id: r.row.id, name: r.row.companyName || '', account: r.row.declareAccount || '', state: r.state, error: r.error || '' }));
  }
  key(platformId, id) { return JSON.stringify([platformId, String(id)]); }
  async context(platformId) {
    const p = await this.platforms.authenticate(platformId);
    const api = async (route, method = 'POST', body) => {
      const value = await this.request(p.url.replace(/\/+$/, '') + '/' + route, method, body, p.token);
      return value.data !== undefined ? value.data : value;
    };
    if(p.connectionMode==='proxy')api.device=(row,action)=>this.request(p.url.replace(/\/+$/,'')+`/__rpa_proxy/ukey/${encodeURIComponent(row.id)}/${action}`,'POST',{},null,false,{headers:{'X-Rpa-Runtime-Key':p.proxyKey}});
    api.proxy=p.connectionMode==='proxy';
    return { api, username: p.username };
  }
  bridge(platformId,row,host){return this.bridges.ensure({id:this.key(platformId,row.id),deviceId:row.id,host,getConnection:()=>this.platforms.authenticate(platformId)});}
  async shutdown(){await this.bridges.shutdown();for(const record of this.records)if(record.proxyHost&&record.attachAttempted){record.state='待清理';record.error='本机代理通道已关闭，请断开后重新挂载';}await this.persist();}
  async list(platformId, filters = {}) {
    const { api } = await this.context(platformId);
    const user = await api('api/user/current', 'POST', {});
    if (user?.id == null) throw Error('无法获取当前登录用户，请检查云后台账号权限');
    const page = Math.max(1, Math.min(100000, Math.floor(Number(filters.page) || 1)));
    const query = [{ property: 'keyword', value: String(filters.keyword || '').slice(0, 200) }];
    const data = await api('robot/usbKey/usbAccountPage', 'POST', { page, start: (page - 1) * 20, size: 20, query });
    if (!Array.isArray(data?.rows)) throw Error('云后台返回的UKey列表格式无效');
    data.rows = data.rows.map(publicRow);
    for (const row of data.rows) this.rows.set(this.key(platformId, row.id), row);
    return { platformId, rows: data.rows, total: Number(data.records ?? data.total ?? data.rows.length), page, userId: user.id, mounted: this.mounted() };
  }
  async ports() { return native.parsePorts(await this.run(['port'])); }
  matches(port, row, proxyHost) { return port.host.toLowerCase() === String(proxyHost || row.hostIpAddress).toLowerCase() && port.busId === String(row.busId); }
  async remote(row, action, api) {
    native.validateDevice(row);
    const alreadyReleased = message => action === 'unbind' && /already unbound|not bound|already not attached|设备未绑定|设备已解绑/i.test(String(message));
    for (let attempt = 0; attempt < (action === 'unbind' ? 3 : 1); attempt++) {
      try {
        const response = api?.device?await api.device(row,action):await this.request(`http://${row.daemonIpAddress}:${row.daemonPort}/usbip/${action}`, 'POST', { busId: row.busId }, null, true, { timeoutMs: 5000 });
        const result = response.data && typeof response.data === 'object' ? response.data : response;
        if (result.success === true || result.success === 'true') return;
        throw Error(result.message || result.msg || result.error || '服务未返回成功状态');
      } catch (error) {
        if (alreadyReleased(error.message)) return;
        if (action !== 'unbind' || attempt === 2) throw Error(`远端${action === 'bind' ? '绑定' : '解绑'}失败（${row.daemonIpAddress}:${row.daemonPort}，busId=${row.busId}）：${error.message}`);
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  }
  async currentBinding(api, row) {
    for (let page = 1; page <= 100; page++) {
      const data = await api('robot/usbKey/usbAccountPage', 'POST', { page, start: (page - 1) * 20, size: 20,
        query: [{ property: 'keyword', value: String(row.declareAccount || row.companyName || '').slice(0, 200) }] });
      if (!Array.isArray(data?.rows)) throw Error('无法确认设备当前占用状态');
      const found = data.rows.find(item => String(item.id) === String(row.id));
      if (found) return publicRow(found);
      if (!data.rows.length || page * 20 >= Number(data.records ?? data.total ?? 0)) break;
    }
    throw Error('未查到设备当前状态，请检查云后台后重试');
  }
  async cleanup(record, api) {
    record.error = '';
    let step = '本机USB/IP断开';
    try {
      if (record.attachAttempted) {
        const ports = await this.ports();
        if (ports.some(p => !p.host || !p.busId)) throw Error('无法确认USB/IP端口对应关系，请检查本机驱动后重试');
        let detachError;
        for (const port of ports.filter(p => this.matches(p, record.row,record.proxyHost))) {
          try { await this.run(['detach', '-p', port.port]); } catch (error) { detachError = error; }
        }
        for (let attempt = 0; ; attempt++) {
          const remaining = await this.ports();
          if (remaining.some(p => !p.host || !p.busId)) throw Error('无法确认断开后的USB/IP端口对应关系');
          if (!remaining.some(p => this.matches(p, record.row,record.proxyHost))) break;
          if (attempt >= 9) throw Error(detachError?.message || '本机UKey尚未断开，请重试');
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        record.attachAttempted = false; await this.persist();
      }
      if(record.proxyHost)await this.bridges.close(this.key(record.platformId,record.row.id));
      // 释放云端占用后，不可再依据旧记录解绑已被其他会话重新占用的设备。
      let skippedRemote = false;
      if (!record.reserveAttempted && record.bindAttempted) {
        step = '确认远端当前占用';
        const current = await this.currentBinding(api, record.row);
        if (Number(current.status) === 2 || current.userConnectionId != null) {
          record.bindAttempted = false; skippedRemote = true; await this.persist();
        } else if (String(current.busId) === String(record.row.busId) && String(current.hostIpAddress) === String(record.row.hostIpAddress)) {
          record.row.daemonIpAddress = current.daemonIpAddress;
          record.row.daemonPort = current.daemonPort;
        } else throw Error('设备对应关系已变化，停止解绑旧记录');
      }
      step = '远端设备解绑';
      let remoteError;
      if (record.bindAttempted) {
        try { await this.remote(record.row, 'unbind',api); record.bindAttempted = false; await this.persist(); }
        catch (error) { remoteError = error; }
      }
      step = '云后台释放占用';
      if (record.reserveAttempted) {
        try {
          const result = await api(`robot/usbKey/userDisconnect/${encodeURIComponent(record.row.id)}`, 'PUT');
          if (result === false || typeof result === 'number' && result < 0 || result?.success === false) throw Error('平台未确认释放占用');
          record.reserveAttempted = false; await this.persist();
        } catch (error) { throw Error(error.message + (remoteError ? '；' + remoteError.message : '')); }
      }
      if (remoteError) { step = '本机已断开，云端占用已释放；远端解绑尚未确认'; throw remoteError; }
      this.records = this.records.filter(r => r !== record);
      await this.persist();
      return skippedRemote ? '本机及原云端占用已释放；设备已被重新占用，未操作新连接' : '';
    } catch (error) {
      record.error = `${step}：${error.message}`;
      record.state = record.reserveAttempted ? '待清理' : '已释放，远端待确认'; await this.persist();
      throw Error(record.error);
    }
  }
  async operate(platformId, id, action) {
    if (!['mount', 'renew', 'disconnect', 'replug'].includes(action)) throw Error('不支持的UKey操作');
    let record = this.records.find(r => r.platformId === platformId && String(r.row.id) === String(id));
    let row = record?.row || this.rows.get(this.key(platformId, id));
    if (!row) throw Error('请先查询UKey列表');
    let api,username;
    try {({api,username}=await this.context(platformId));}
    catch(error){
      if(action!=='disconnect'||!record)throw error;
      // An unavailable proxy must not prevent detaching the local driver. Keep
      // remote cleanup in the journal until its original account is reachable.
      const unavailable=async()=>{throw Error('云后台会话不可用，远端清理需稍后重试：'+error.message);};api=unavailable;api.device=unavailable;username=record.username;
    }
    if (record && record.username !== username) throw Error('请恢复原挂载账号后操作');
    if (!record && action !== 'mount') {
      row = await this.currentBinding(api, row);
      if (action !== 'replug' || Number(row.status) === 2 || row.userConnectionId != null) {
        const user = await api('api/user/current', 'POST', {});
        if (user?.id == null || row.userConnectionId == null || String(user.id) !== String(row.userConnectionId)) {
          throw Error('该UKey未由当前登录账号占用，请刷新列表后核对使用人');
        }
        if (action === 'renew') {
          await api(`robot/usbKey/userConnectRenewal/${encodeURIComponent(id)}`, 'PUT');
          return 'UKey续期成功';
        }
        native.validateDevice(row);
        // Recover the current user's executor/IDE mount using the same retryable cleanup journal.
        record = { platformId, username, row, state: '待清理',
          reserveAttempted: true, bindAttempted: true, attachAttempted: true };
        if(api.proxy)record.proxyHost=await this.bridge(platformId,row);
        this.records.push(record); await this.persist();
      }
    }
    if (action === 'mount') {
      if (record || Number(row.status) !== 1) throw Error('请选择可用且未在本机挂载的UKey');
      native.validateDevice(row);
      if ((await this.ports()).some(p => !p.host || this.matches(p, row))) throw Error('该UKey已在本机连接或端口信息不完整');
      const pending = { platformId, username, row, state: '挂载中', reserveAttempted: true };
      this.records.push(pending); await this.persist();
      try {
        try {
          await api('robot/usbKey/userConnect?' + new URLSearchParams({ id: row.id, companyName: row.companyName || '', declareAccount: row.declareAccount || '', declareSystem: row.declareSystem || '' }), 'GET');
        } catch (error) { if (error.rejected) { pending.reserveAttempted = false; await this.persist(); } throw error; }
        pending.bindAttempted = true; await this.persist();
        await this.remote(row, 'bind',api);
        if(api.proxy){pending.proxyHost=await this.bridge(platformId,row);await this.persist();}
        pending.attachAttempted = true; await this.persist();
        await this.run(['attach', '-r', pending.proxyHost || row.hostIpAddress, '-b', String(row.busId)]);
        for (let attempt = 0; attempt < 10; attempt++) {
          if ((await this.ports()).some(p => this.matches(p, row,pending.proxyHost))) {
            pending.state = '已挂载'; await this.persist(); return 'UKey已挂载到本机';
          }
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        throw Error('未检测到本机挂载端口');
      } catch (error) {
        pending.state = '待清理'; await this.persist();
        try { await this.cleanup(pending, api); }
        catch (cleanupError) { throw Error(`${error.message}；清理未完成，可重试断开：${cleanupError.message}`); }
        throw Error(`${error.message}；本次挂载已回滚`);
      }
    }
    if (action === 'renew') {
      if (!record || record.state !== '已挂载') throw Error('请先在本机挂载UKey');
      if (!(await this.ports()).some(p => this.matches(p, row,record.proxyHost))) throw Error('本机挂载已失效，请先断开后重新挂载');
      await api(`robot/usbKey/userConnectRenewal/${encodeURIComponent(id)}`, 'PUT');
      return 'UKey续期成功';
    }
    if (action === 'disconnect') {
      if (!record) throw Error('未找到本机挂载记录');
      return await this.cleanup(record, api) || 'UKey已断开';
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(String(row.deviceIpAddress || '')) || !Number.isInteger(Number(row.devicePort)) || Number(row.devicePort) < 1 || Number(row.devicePort) > 65535 || !/^\d+$/.test(String(row.port)) || Number(row.port) < 1) throw Error('设备缺少有效的Hub地址或端口');
    if (Number(row.status) === 2 && !record) throw Error('UKey正在被其他连接使用');
    if (record) {
      const warning = await this.cleanup(record, api);
      if (warning) throw Error(warning + '；未执行重新插拔');
    }
    const response = api.device?await api.device(row,'replug'):await this.request(`http://${row.deviceIpAddress}:${row.devicePort}/hub/restartBusId`, 'POST', { busId: String(row.port) }, null, true);
    const result = response.data && typeof response.data === 'object' ? response.data : response;
    if (result.success !== true && result.success !== 'true') throw Error('重新插拔失败，请刷新设备状态后重试');
    return '重新插拔成功，请等待设备上线后重新挂载';
  }
}

module.exports = { UkeyService };
