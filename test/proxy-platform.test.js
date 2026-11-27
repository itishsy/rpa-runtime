'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {fixture,server,fakeWindows,desktop}=require('./helpers');
const {RuntimeApp}=require('../src/runtime-app');
test('proxy switch needs only address/key, reads remote name and rejects invalid keys before saving',async t=>{
  const gateway=await server(t,(call,res,json)=>{
    if(call.headers['x-rpa-runtime-key']!=='runtime-test-key')return json(null,403);
    json({protocol:1,accountId:'account-a',name:'自动读取的云后台',username:'remote-user',access_token:'remote-token',custId:7,custName:'remote company'});
  });
  const context=await fixture(t),app=await new RuntimeApp({...context,version:'test',windows:fakeWindows(),desktop:desktop()}).init({timers:false,autoConnect:false});context.beforeCleanup.push(async()=>{await app.ukey.shutdown();await app.platforms.queue;await app.logger.queue;});
  await app.savePlatforms([{connectionMode:'proxy',proxyAutoName:true,name:'',url:gateway.base+'/longhu/api',proxyKey:'runtime-test-key'}]);
  assert.equal(app.platforms.records[0].name,'自动读取的云后台');assert.equal(app.platforms.records[0].username,'remote-user');assert.equal(app.platforms.records[0].passwordEncrypted,undefined);assert.equal(app.snapshot().nginx,undefined);assert.equal(app.nginxControl,undefined);
  const before=structuredClone(app.platforms.records);
  await assert.rejects(app.savePlatforms([...app.platforms.list(),{connectionMode:'proxy',proxyAutoName:true,name:'',url:gateway.base+'/other/api',proxyKey:'bad'}]),/密钥/);
  assert.deepEqual(app.platforms.records,before);
});
test('proxy cloud service obtains remote session without OAuth and writes executor proxy URL/token',async t=>{
  let token='remote-session-one',remoteId='account-a';
  const gateway=await server(t,(call,res,json)=>{
    assert.equal(call.headers['x-rpa-runtime-key'],'runtime-test-key');
    if(call.url.pathname!=='/longhu/api/__rpa_proxy/session')throw Error('Runtime must not call local OAuth');
    json({protocol:1,accountId:remoteId,name:'remote',username:'remote-user',access_token:token,custId:7,custName:'remote company',expiresAt:Date.now()+3600000});
  });
  const context=await fixture(t),app=await new RuntimeApp({...context,version:'test',windows:fakeWindows(),desktop:desktop()}).init({timers:false,autoConnect:false});
  const managementServer=app.config.settings.server;
  context.beforeCleanup.push(async()=>{await app.ukey.shutdown();await app.platforms.queue;await app.logger.queue;});
  await app.savePlatforms([{name:'remote proxy',connectionMode:'proxy',url:gateway.base+'/longhu/api',proxyKey:'runtime-test-key'}]);const id=app.platforms.records[0].id;
  await app.activatePlatform(id,{start:false});
  assert.equal(app.config.get('rpa.server'),gateway.base+'/longhu/api');assert.equal(app.config.get('rpa.token'),token);assert.equal(app.config.settings.server,managementServer);
  assert.equal(app.snapshot().currentPlatform.connectionMode,'proxy');assert.ok(!JSON.stringify(app.snapshot().platforms).includes('runtime-test-key'));
  token='remote-session-two';assert.equal((await app.platforms.authenticate(id)).token,token);
  remoteId='account-b';await assert.rejects(app.platforms.authenticate(id),/账号已变化/);
  assert.equal(app.platforms.decrypt(app.platforms.get(id).tokenEncrypted),'remote-session-two');
  const persisted=await fs.readFile(path.join(context.userData,'platform-accounts.json'),'utf8');assert.ok(!persisted.includes('"proxyKey":'));
});
