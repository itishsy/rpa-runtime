'use strict';
// Migration only: stop a positively identified legacy Runtime proxy. No start/config API.
const path=require('node:path'),http=require('node:http'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const {read}=require('./config');
async function probe(port,nonce){return new Promise(resolve=>{const req=http.get({host:'127.0.0.1',port,path:'/__rpa_nginx_'+nonce,timeout:500},res=>{let body='';res.on('data',b=>{body+=b;if(body.length>128)req.destroy();});res.on('end',()=>resolve(res.statusCode===200&&body===nonce));res.on('error',()=>resolve(false));});req.on('error',()=>resolve(false));req.on('timeout',()=>{req.destroy();resolve(false);});});}
async function retireLegacyNginx({userData,executable,check=probe,execute=promisify(execFile)}){
  const root=path.resolve(userData,'nginx-proxy'),pid=await read(path.join(root,'logs','nginx.pid'));
  if(!/^\d+$/.test(pid))return false;
  let settings;try{settings=JSON.parse(await read(path.join(root,'settings.json'),'{}'));}catch{return false;}
  if(!/^[a-f0-9]{32}$/.test(settings.nonce||'')||!Number.isInteger(settings.port)||settings.port<1||settings.port>65535||!await check(settings.port,settings.nonce))return false;
  if(!executable)throw Error('检测到旧版Runtime代理仍在运行，请退出旧版Runtime后重新启动');
  await execute(executable,['-p',root.replace(/\\/g,'/')+'/', '-c',path.join(root,'conf','nginx.conf').replace(/\\/g,'/'),'-s','stop'],{cwd:root,windowsHide:true,timeout:5000});
  return true;
}
module.exports={retireLegacyNginx};
