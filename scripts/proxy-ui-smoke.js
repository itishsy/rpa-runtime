'use strict';
const {_electron:electron}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
async function main(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'runtime-proxy-ui-'));let app;const calls=[];
  const gateway=http.createServer((req,res)=>{calls.push(req.url);res.setHeader('Content-Type','application/json');if(req.url==='/longhu/api/__rpa_proxy/session'&&req.headers['x-rpa-runtime-key']==='ui-proxy-key')return res.end(JSON.stringify({code:200,data:{protocol:1,accountId:'remote-one',name:'自动读取的云后台',username:'proxy-user',access_token:'ui-proxy-token',custId:7,custName:'remote company'}}));res.statusCode=503;res.end('{}');});
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${gateway.address().port}/longhu/api`,userData=path.join(root,'user');
  await fs.mkdir(userData,{recursive:true});await fs.writeFile(path.join(userData,'settings.json'),JSON.stringify({workPath:path.join(root,'work'),machineCode:'PROXY-UI',port:gateway.address().port,autoStart:false,autoUpdate:false,launchAtLogin:false}));
  try{
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    app=await electron.launch({executablePath:process.env.RPA_RUNTIME_PACKAGED_EXE||process.env.RPA_RUNTIME_ELECTRON||require('electron'),args:[...(process.env.RPA_RUNTIME_PACKAGED_EXE?[]:[path.resolve('.')]),'--ui-test','--runtime-user-data='+userData],env});const page=await app.firstWindow();await page.waitForSelector('#robot-hero');
    await page.click('[data-page="settings"]');await page.click('[data-settings-tab="backends"]');await page.click('[data-action="add-platform"]');
    assert.equal(await page.locator('[data-settings-tab="nginx"]').count(),0);assert.equal(await page.evaluate(()=>typeof window.runtime.nginxControl),'undefined');
    await page.fill('#platform-form [name="name"]','直连草稿');await page.selectOption('#platform-form [name="deploymentType"]','standalone');await page.fill('#platform-form [name="url"]','https://direct.example/api');await page.fill('#platform-form [name="username"]','direct-user');
    await page.check('#platform-form [name="enableProxy"]');await page.fill('#platform-form [name="proxyUrl"]',url);
    await page.uncheck('#platform-form [name="enableProxy"]');assert.equal(await page.locator('#platform-form [name="url"]').inputValue(),'https://direct.example/api');assert.equal(await page.locator('#platform-form [name="username"]').inputValue(),'direct-user');
    await page.check('#platform-form [name="enableProxy"]');assert.equal(await page.locator('#platform-form [name="proxyUrl"]').inputValue(),url);
    assert.equal(await page.locator('#platform-form input:visible').count(),3);await page.fill('#platform-form [name="proxyKey"]','ui-proxy-key');
    assert.equal(await page.locator('#platform-form [name="username"]').isVisible(),false);assert.equal(await page.locator('#platform-form [name="password"]').isVisible(),false);
    await page.click('#platform-save');await page.waitForFunction(()=>!state.busy&&!document.querySelector('#platform-dialog').open);
    assert.match(await page.locator('#platform-table').innerText(),/proxy-user/);assert.match(await page.locator('#platform-table').innerText(),/自动读取的云后台/);const id=await page.evaluate(()=>state.platforms[0].id);
    await page.evaluate(id=>window.runtime.switchPlatform(id),id);await page.waitForFunction(()=>state.authenticated&&!state.busy);
    const properties=await fs.readFile(path.join(root,'work/application.properties'),'utf8');assert.ok(properties.includes('rpa.server='+url));assert.ok(properties.includes('rpa.token=ui-proxy-token'));assert.ok(!properties.includes('ui-proxy-key'));assert.ok(!calls.some(url=>url.includes('/oauth/')));
    await page.click('[data-action="edit-platform"]');assert.equal(await page.locator('#platform-form [name="enableProxy"]').isChecked(),true);assert.equal(await page.locator('#platform-form [name="proxyUrl"]').inputValue(),url);
    await fs.mkdir('artifacts',{recursive:true});await page.screenshot({path:path.resolve('artifacts/proxy-service-settings.png')});await page.click('[data-action="close-platform"]');
    console.log('Runtime代理界面通过：免本地登录、读取远端账号、代理地址与Token写入执行器、密钥不写入Jar配置。');
  }finally{if(app)await app.close();gateway.closeAllConnections();await new Promise(resolve=>gateway.close(resolve));await fs.rm(root,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
