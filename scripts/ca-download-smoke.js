'use strict';
const {app,net}=require('electron');
const path=require('node:path');
const {CaManager,downloadAnonymous}=require('../src/ca-manager');
app.setPath('userData',path.resolve('artifacts/ca-net-profile'));
app.whenReady().then(async()=>{
 try {
  let injectFailure=process.argv.includes('--force-fallback');
  const primary=async(...args)=>{if(injectFailure){injectFailure=false;throw Error('模拟net::ERR_CONTENT_LENGTH_MISMATCH')}return net.fetch(...args)};
  const manager=await new CaManager({userData:path.resolve('artifacts/ca-download-check'),download:(url,target,options)=>downloadAnonymous(url,target,{...options,fetchImpl:primary,fallbackFetchImpl:globalThis.fetch})}).init();
  const record=manager.records.find(item=>item.id===(process.argv[2]||'qingdao-gjj'));
  if(!record)throw Error('找不到指定CA地区');
  let last=0;
  for(const p of record.packages){
   const target=await manager.prepare(p,progress=>{
    if(progress.stage==='retry')console.log('下载中断，正在自动重试/续传');
    if(progress.received-last>=10*1024*1024){last=progress.received;console.log('已接收 '+Math.floor(last/1024/1024)+' MB')}
   });
   console.log('系统证书验证、官方下载、ZIP和EXE校验通过；未执行安装：'+target);
  }
  app.exit(0);
 }catch(error){console.error(error);app.exit(1)}
});
