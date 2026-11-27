'use strict';
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),asar=require('@electron/asar');
async function main(){
  const project=path.resolve(__dirname,'..'),version=require('../package.json').version;
  const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'runtime-code-update-')),staging=path.join(temporary,'app'),destination=path.join(project,'dist',version+'-code-update');
  await fs.mkdir(staging,{recursive:true});await fs.mkdir(destination,{recursive:true});
  for(const directory of ['electron','src','renderer','assets'])await fs.cp(path.join(project,directory),path.join(staging,directory),{recursive:true});
  await fs.copyFile(path.join(project,'package.json'),path.join(staging,'package.json'));
  await fs.cp(path.join(project,'node_modules','adm-zip'),path.join(staging,'node_modules','adm-zip'),{recursive:true});
  const archive=path.join(destination,'app.asar');await asar.createPackage(staging,archive);
  await fs.copyFile(path.join(__dirname,'apply-code-update.ps1'),path.join(destination,'apply-code-update.ps1'));
  await fs.writeFile(path.join(destination,'update-runtime.bat'),'@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0apply-code-update.ps1"\r\npause\r\n');
  const sha=crypto.createHash('sha256').update(await fs.readFile(archive)).digest('hex');await fs.writeFile(path.join(destination,'app.asar.sha256'),sha+'\n');
  await fs.writeFile(path.join(project,'artifacts','code-update-path.txt'),destination);
  console.log('Runtime code update: '+destination);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
