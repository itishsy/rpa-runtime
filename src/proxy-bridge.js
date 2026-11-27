'use strict';
const net=require('node:net'),http=require('node:http'),https=require('node:https');
const {createHash}=require('node:crypto');
class ProxyBridges {
  constructor(){this.entries=new Map();}
  async ensure({id,deviceId,getConnection,host}){
    if(this.entries.has(id))return this.entries.get(id).ready;
    const bytes=createHash('sha256').update(id).digest();host ||= `127.77.${bytes[0]}.${1+bytes[1]%253}`;
    if(!/^127\.77\.\d{1,3}\.\d{1,3}$/.test(host))throw Error('UKey代理本机地址无效');
    const entry={host,sockets:new Set()};this.entries.set(id,entry);
    const server=net.createServer(local=>{
      entry.sockets.add(local);local.once('close',()=>entry.sockets.delete(local));local.on('error',()=>{});local.pause();
      void (async()=>{
        const p=await getConnection();if(local.destroyed)return;
        const url=new URL(p.url.replace(/\/+$/,'')+`/__rpa_proxy/ukey/${encodeURIComponent(deviceId)}/tunnel`);
        const req=(url.protocol==='https:'?https:http).request(url,{method:'GET',timeout:15000,headers:{Connection:'Upgrade',Upgrade:'rpa-usbip','X-Rpa-Runtime-Key':p.proxyKey}});
        req.on('error',()=>local.destroy());req.on('timeout',()=>req.destroy(Error('UKey代理通道连接超时')));req.on('response',res=>{res.resume();local.destroy();});
        local.once('close',()=>req.destroy());
        req.on('upgrade',(res,socket,head)=>{
          if(res.statusCode!==101||String(res.headers.upgrade).toLowerCase()!=='rpa-usbip'||local.destroyed){socket.destroy();local.destroy();return;}
          req.setTimeout(0);socket.setKeepAlive(true,30000);entry.sockets.add(socket);socket.once('close',()=>{entry.sockets.delete(socket);local.destroy();});socket.on('error',()=>local.destroy());local.once('close',()=>socket.destroy());
          if(head.length)local.write(head);socket.pipe(local);local.pipe(socket);local.resume();
        });req.end();
      })().catch(()=>local.destroy());
    });entry.server=server;
    entry.ready=new Promise((resolve,reject)=>{server.once('error',error=>{this.entries.delete(id);reject(Error('无法建立本机UKey代理端口 '+host+':3240：'+error.message));});server.listen({host,port:3240,exclusive:true},()=>resolve(host));});
    return entry.ready;
  }
  async close(id){const entry=this.entries.get(id);if(!entry)return;this.entries.delete(id);for(const socket of entry.sockets)socket.destroy();await new Promise(resolve=>entry.server.close(resolve));}
  async shutdown(){await Promise.all([...this.entries.keys()].map(id=>this.close(id)));}
}
module.exports={ProxyBridges};
