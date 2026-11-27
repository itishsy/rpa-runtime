'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {retireLegacyNginx}=require('../src/retire-nginx');
test('removed nginx feature only stops a legacy Runtime instance with matching private health proof',async t=>{
  const userData=await fs.mkdtemp(path.join(os.tmpdir(),'retire-runtime-proxy-'));t.after(()=>fs.rm(userData,{recursive:true,force:true}));let stopped=0;
  const options={userData,executable:'legacy-nginx.exe',execute:async(exe,args,opts)=>{stopped++;assert.equal(exe,'legacy-nginx.exe');assert.deepEqual(args.slice(-2),['-s','stop']);assert.equal(opts.windowsHide,true);assert.equal(opts.cwd,path.join(userData,'nginx-proxy'));},check:async()=>true};
  assert.equal(await retireLegacyNginx(options),false);assert.equal(stopped,0);
  const root=path.join(userData,'nginx-proxy');await fs.mkdir(path.join(root,'logs'),{recursive:true});await fs.writeFile(path.join(root,'logs/nginx.pid'),'12345');await fs.writeFile(path.join(root,'settings.json'),JSON.stringify({port:8088,nonce:'a'.repeat(32)}));
  assert.equal(await retireLegacyNginx({...options,check:async()=>false}),false);assert.equal(stopped,0);
  assert.equal(await retireLegacyNginx(options),true);assert.equal(stopped,1);
  await fs.writeFile(path.join(root,'settings.json'),JSON.stringify({port:8088,nonce:'invalid'}));assert.equal(await retireLegacyNginx(options),false);assert.equal(stopped,1);
});
