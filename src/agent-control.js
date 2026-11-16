'use strict';
const http=require('node:http');
const {timingSafeEqual}=require('node:crypto');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function summary(app){
  const platform=app.platforms?.records.find(item=>item.id===app.config.settings.activePlatformId);
  return {machineCode:app.config.settings.machineCode,executorPort:app.config.settings.port,
    mode:app.config.settings.executionMode||'production',status:app.runtime.status,takeover:app.config.settings.agentTakeover||null,
    platformName:platform?.name||platform?.custName||''};
}
function createAgentControl(app){
  let server;const pending=new Map();
  const token=()=>String(app.config.get('rpa.debug.access-token')||process.env.RPA_DEBUG_ACCESS_TOKEN||'');
  async function takeover(input){
    for(const key of ['requestId','machineCode','appCode','taskCode','flowCode'])if(typeof input[key]!=='string'||!input[key]||input[key].length>200)throw Error('接管参数缺失或过长：'+key);
    if(input.machineCode!==app.config.settings.machineCode)throw Error('目标设备编号不匹配');
    const key=JSON.stringify(input),previous=app.config.settings.agentTakeover;
    if(pending.has(input.requestId)){if(pending.get(input.requestId).key!==key)throw Error('接管请求编号冲突');return pending.get(input.requestId).promise;}
    if(previous?.requestId===input.requestId){
      if(previous.key!==key)throw Error('接管请求编号冲突');
      if(previous.state!=='completed'||app.config.settings.executionMode!=='debug')throw Error('上次接管未确认完成，请在 Runtime 核对运行状态');
      if(await app.runtime.probe()!==0)throw Error('调试执行器尚未空闲');
      return summary(app);
    }
    if(app.config.settings.executionMode==='debug'&&previous&&previous.requestId!==input.requestId)throw Error('设备已被其他接管会话占用，请在 Runtime 恢复生产后重试');
    const promise=app.run('Agent 接管',async()=>{
      app.requireAuth();
      let state;try{state=await app.runtime.probe()}catch(_){state=-1}
      if(state===1||state===2)throw Error('执行器正在执行业务，请等待空闲后接管');
      await app.config.save({agentTakeover:{...input,key,state:'switching'},executionMode:'debug'});
      await app.runtime.stop();
      await app.runtime.start();
      let ready=false;
      const deadline=Date.now()+90000;
      while(Date.now()<deadline){try{if(await app.runtime.probe()===0){ready=true;break;}}catch(_){}await delay(1000);}
      if(!ready)throw Error('调试执行器启动超时，请在 Runtime 核对；未自动恢复生产');
      await app.config.save({agentTakeover:{...input,key,state:'completed'}});
      return summary(app);
    });
    pending.set(input.requestId,{key,promise});
    try{return await promise;}finally{pending.delete(input.requestId);}
  }
  return {takeover,summary:()=>summary(app),async start(){
    if(server||!app.config.settings.agentControlEnabled)return;
    // An unconfigured token is normal on first launch. Keep control closed
    // without surfacing a startup error; never start an unauthenticated listener.
    if(!token().trim())return;
    if(token().length<16)throw Error('开启 Agent 接管需要配置至少16位的 rpa.debug.access-token 或 RPA_DEBUG_ACCESS_TOKEN');
    server=http.createServer(async(req,res)=>{
      const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
      try{
        const expected=Buffer.from(token()),supplied=Buffer.from(String(req.headers['x-rpa-debug-token']||''));
        if(expected.length<16||expected.length!==supplied.length||!timingSafeEqual(expected,supplied)){send(401,{error:'Runtime 接管令牌无效'});return;}
        if(req.method==='GET'&&req.url==='/api/agent/status'){send(200,summary(app));return;}
        if(req.method!=='POST'||req.url!=='/api/agent/takeover'){send(404,{error:'接口不存在'});return;}
        let raw='';for await(const part of req){raw+=part;if(Buffer.byteLength(raw)>8192)throw Error('接管请求过大');}
        const input=JSON.parse(raw);if(!input||Object.keys(input).some(key=>!['requestId','machineCode','appCode','taskCode','flowCode'].includes(key)))throw Error('接管请求参数无效');
        send(200,await takeover(input));
      }catch(error){send(409,{error:error.message,...summary(app)});}
    });
    server.requestTimeout=15000;server.headersTimeout=10000;
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(app.config.settings.agentControlPort,'0.0.0.0',resolve);});
  },address:()=>server?.address(),async close(){if(server){const current=server;server=null;current.closeIdleConnections?.();await new Promise(resolve=>current.close(resolve));}}};
}
module.exports={createAgentControl};
