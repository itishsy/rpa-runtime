'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createAgentControl}=require('../src/agent-control');
function fake(){const app={config:{settings:{machineCode:'device',port:9090,executionMode:'production',agentControlEnabled:true,agentControlPort:0,agentTakeover:null},get:()=> 'test-debug-token-123456789',async save(patch){Object.assign(this.settings,patch)}},runtime:{status:'Runnable',stops:0,starts:0,async probe(){return 0},async stop(){this.stops++},async start(){this.starts++}},requireAuth(){},async run(_label,work){return work()}};return app}
const input={requestId:'request-1',machineCode:'device',appCode:'app',flowCode:'flow',taskCode:'task'};
test('Runtime control authenticates, switches once, verifies device and refuses conflicting ownership',async t=>{
 const app=fake(),control=createAgentControl(app);await control.start();t.after(()=>control.close());const base='http://127.0.0.1:'+control.address().port;
 assert.equal((await fetch(base+'/api/agent/status')).status,401);
 await assert.rejects(control.takeover({...input,machineCode:'other'}),/设备/);assert.equal(app.runtime.stops,0);
 const headers={'X-RPA-Debug-Token':'test-debug-token-123456789','Content-Type':'application/json'};
 app.platforms={records:[{id:'one',name:'万科',tokenEncrypted:'private'},{id:'two',name:'龙湖'}]};
 const readStatus=()=>fetch(base+'/api/agent/status',{headers}).then(response=>response.json());
 app.config.settings.activePlatformId='one';
 const first=await readStatus();
 assert.equal(first.platformName,'万科');
 assert.ok(!JSON.stringify(first).includes('private'));
 app.config.settings.activePlatformId='two';
 assert.equal((await readStatus()).platformName,'龙湖');
 const call=()=>fetch(base+'/api/agent/takeover',{method:'POST',headers,body:JSON.stringify(input)}).then(r=>r.json());
 const [a,b]=await Promise.all([call(),call()]);assert.equal(a.mode,'debug');assert.equal(b.takeover.state,'completed');assert.equal(app.runtime.stops,1);assert.equal(app.runtime.starts,1);
 await assert.rejects(control.takeover({...input,requestId:'other'}),/占用/);
 await assert.rejects(control.takeover({...input,flowCode:'other'}),/冲突/);
})
test('busy and failed restart never produce a successful takeover or replay restart',async()=>{
 const busy=fake();busy.runtime.probe=async()=>1;await assert.rejects(createAgentControl(busy).takeover(input),/执行业务/);assert.equal(busy.runtime.stops,0);assert.equal(busy.config.settings.executionMode,'production');
 const failed=fake();failed.runtime.start=async()=>{throw Error('launch failed')};const control=createAgentControl(failed);
 await assert.rejects(control.takeover(input),/launch failed/);assert.equal(failed.config.settings.executionMode,'debug');assert.equal(failed.config.settings.agentTakeover.state,'switching');
 await assert.rejects(control.takeover(input),/未确认完成/);assert.equal(failed.runtime.stops,1);
})

test('remote management verifies identity, exposes safe platforms and replays mutations once',async t=>{
 const app=fake(),calls=[];
 app.platforms={records:[{id:'one',name:'万科',url:'https://one.test',passwordEncrypted:'private-password',tokenEncrypted:'private-token'},{id:'two',name:'龙湖',url:'https://two.test'}]};
 app.config.settings.activePlatformId='one';
 app.switchPlatform=async id=>{calls.push(['switch',id]);app.config.settings.activePlatformId=id;};
 app.control=async(action,options)=>{calls.push([action,options]);app.runtime.status=action==='stop'?'Closed':'Runnable';};
 const control=createAgentControl(app);await control.start();t.after(()=>control.close());
 const base='http://127.0.0.1:'+control.address().port,headers={'X-RPA-Debug-Token':'test-debug-token-123456789','Content-Type':'application/json'};
 assert.equal((await fetch(base+'/api/agent/platforms')).status,401);
 assert.equal((await fetch(base+'/api/agent/control',{method:'POST',body:'{}'})).status,401);
 const response=await fetch(base+'/api/agent/platforms',{headers}),platforms=await response.json();
 assert.equal(platforms.platforms.length,2);assert.equal(platforms.platforms[0].current,true);assert.equal(platforms.managementAvailable,true);
 assert.ok(!JSON.stringify(platforms).includes('private-'));
 const invoke=async body=>{const response=await fetch(base+'/api/agent/control',{method:'POST',headers,body:JSON.stringify(body)});return {status:response.status,data:await response.json()};};
 const request={machineCode:'device',requestId:'switch-1',action:'switch',platformId:'two'};
 assert.equal((await invoke({...request,machineCode:'other'})).status,409);assert.equal(calls.length,0);
 assert.equal((await invoke({...request,action:'cleandb'})).status,409);assert.equal(calls.length,0);
 const results=await Promise.all([invoke(request),invoke(request)]);
 assert.ok(results.every(item=>item.status===200&&item.data.platformName==='龙湖'));
 assert.equal(calls.length,1);assert.equal((await invoke({...request,platformId:'one'})).status,409);
 assert.equal((await invoke({machineCode:'device',requestId:'stop-1',action:'stop'})).data.status,'Closed');
 assert.equal((await invoke({machineCode:'device',requestId:'start-1',action:'start'})).data.status,'Runnable');
 assert.deepEqual(calls,[['switch','two'],['stop',{waitForReady:true}],['start',{waitForReady:true}]]);
 app.control=async()=>{calls.push(['failed']);throw Error('启动失败');};
 const failed={machineCode:'device',requestId:'failed',action:'start'};
 assert.equal((await invoke(failed)).status,409);assert.equal((await invoke(failed)).status,409);
 assert.equal(calls.filter(call=>call[0]==='failed').length,1);
 app.config.settings.machineCode='';app.config.settings.executionMode='debug';app.control=async action=>{calls.push([action]);};
 assert.equal((await invoke({machineCode:'',requestId:'stop-without-production-machine-code',action:'stop'})).status,200);
})

test('Runtime remote control skips startup without a token and still rejects short configured tokens',async()=>{
 const previous=process.env.RPA_DEBUG_ACCESS_TOKEN;delete process.env.RPA_DEBUG_ACCESS_TOKEN;
 try {
 const app=fake();app.config.settings.agentControlEnabled=false;let control=createAgentControl(app);await control.start();assert.equal(control.address(),undefined)
 app.config.settings.agentControlEnabled=true;
 for(const value of ['', '   ']){app.config.get=()=>value;control=createAgentControl(app);await control.start();assert.equal(control.address(),undefined)}
 app.config.get=()=> 'short';control=createAgentControl(app);await assert.rejects(control.start(),/至少16位/)
 } finally {if(previous===undefined)delete process.env.RPA_DEBUG_ACCESS_TOKEN;else process.env.RPA_DEBUG_ACCESS_TOKEN=previous}
})

test('stopped debug executor can explicitly return to production mode',async()=>{
 const {RuntimeApp}=require('../src/runtime-app');const app=new RuntimeApp({});const state=fake();app.config=state.config;app.runtime=state.runtime;app.authenticated=true;app.config.settings.executionMode='debug';app.runtime.probe=async()=>{throw Error('offline')};await app.control('production');assert.equal(app.config.settings.executionMode,'production');assert.equal(app.config.settings.agentTakeover,null);assert.equal(app.runtime.starts,1)
})
