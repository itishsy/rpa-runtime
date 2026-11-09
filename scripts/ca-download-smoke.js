'use strict';
const {app,net}=require('electron');
const path=require('node:path');
const {CaManager,downloadAnonymous}=require('../src/ca-manager');
app.setPath('userData',path.resolve('artifacts/ca-net-profile'));
app.whenReady().then(async()=>{
 try {
  const manager=await new CaManager({userData:path.resolve('artifacts/ca-download-check'),download:(url,target,options)=>downloadAnonymous(url,target,{...options,fetchImpl:net.fetch.bind(net)})}).init();
  const record=manager.records.find(item=>item.id===(process.argv[2]||'qingdao-gjj'));
  if(!record)throw Error('找不到指定CA地区');
  const target=await manager.prepare(record.packages[0],()=>{});
  console.log('系统证书验证、官方下载、ZIP和EXE校验通过；未执行安装：'+target);
  app.exit(0);
 }catch(error){console.error(error);app.exit(1)}
});
