'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { psQuote } = require('./windows');
const { assertCaSafe, compatProfile, vendorProfile } = require('./ca-safety');
const execute = promisify(execFile);
const encoded = text => Buffer.from(text, 'utf16le').toString('base64');
const expand = text => String(text || '').replace(/%([^%]+)%/g, (_, key) => { const entry = Object.entries(process.env).find(([name]) => name.toLowerCase() === key.toLowerCase()); if (!entry) throw new Error(`未找到Windows目录 ${key}`); return entry[1]; });
const nativeGuard = require('node:fs').readFileSync(path.join(__dirname, 'ca-no-reboot.cs'), 'utf8').replace(/^\uFEFF/, '');
const wizardSource = require('node:fs').readFileSync(path.join(__dirname, 'ca-wizard.ps1'), 'utf8').replace(/^\uFEFF/, '');
const cleanupSource = require('node:fs').readFileSync(path.join(__dirname, 'ca-cleanup.ps1'), 'utf8').replace(/^\uFEFF/, '');
const compatSource = require('node:fs').readFileSync(path.join(__dirname, 'ca-compat.ps1'), 'utf8').replace(/^\uFEFF/, '');
const HELPERS = `
function Get-CaSha256([string]$file) {
  $stream=[IO.File]::OpenRead($file); $sha=[Security.Cryptography.SHA256]::Create()
  try {return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}
  finally {$sha.Dispose();$stream.Dispose()}
}
function Assert-PlainPath([string]$target) {
  $absolute=[IO.Path]::GetFullPath($target)
  $cursor=$absolute
  while($cursor) {
    if(Test-Path -LiteralPath $cursor) {
      if((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '驱动路径包含链接，已拒绝操作' }
    }
    $parent=Split-Path -Path $cursor -Parent
    if($parent -eq $cursor){break}; $cursor=$parent
  }
  return $absolute
}
function Get-Product([string]$product) {
  if(!$product){return $false}
  foreach($root in @('HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall')) {
    if($currentUserRoot -and $root.StartsWith('HKCU:')){$root=$root -replace '^HKCU:',$currentUserRoot}; if(Test-Path -LiteralPath ($root+'\\'+$product) -ErrorAction Stop){return $true}
  }
  return $false
}
function Assert-GdcaVersion($plan) {
  foreach($root in @('HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall')) {
    if($currentUserRoot -and $root.StartsWith('HKCU:')){$root=$root -replace '^HKCU:',$currentUserRoot}
    $key=$root+'\\'+$plan.uninstallKey
    if((Test-Path -LiteralPath $key) -and (Get-ItemProperty -LiteralPath $key).DisplayVersion -ne $plan.expectedDisplayVersion) {
      throw '检测到其他版本的 GDCA 数字证书客户端，已停止操作'
    }
  }
}
function Test-HuizhouCaInstalled($plan) {
  $registered=Get-Product $plan.uninstallKey
  $uninstaller=Assert-PlainPath $plan.uninstallFile
  if(!$registered -and !(Test-Path -LiteralPath $uninstaller)){return $false}
  $marker=Assert-PlainPath $plan.detectFile
  if(!(Test-Path -LiteralPath $marker -PathType Leaf) -or (Get-CaSha256 $marker) -ne $plan.detectSha256) {
    throw '检测到其他版本的深圳CA或安装文件不完整，无法确认属于惠州公积金驱动'
  }
  if(!(Test-Path -LiteralPath $uninstaller -PathType Leaf)){throw '惠州公积金CA卸载程序缺失'}
  return $true
}
function Stop-OwnedProcesses($roots) {
  foreach($proc in @(Get-CimInstance Win32_Process)) {
    if(!$proc.ExecutablePath){continue}
    foreach($root in $roots) {
      if($proc.ExecutablePath.StartsWith($root.TrimEnd('\\')+'\\',[StringComparison]::OrdinalIgnoreCase)) { Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop; break }
    }
  }
}
function Assert-CaPrerequisites($plan) {
  if(!$plan.minDotNetRelease){return}
  $release=0
  foreach($root in @('HKLM:\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full')) {
    $installed=Get-ItemProperty -LiteralPath $root -Name Release -ErrorAction SilentlyContinue
    if($installed -and [int]$installed.Release -gt $release){$release=[int]$installed.Release}
  }
  if($release -lt [int]$plan.minDotNetRelease){throw '请先安装.NET Framework 4.5或更高版本，再安装天津CA；本次未启动安装程序，也不会自动安装.NET或重启系统'}
}
`;
class CaWindows {
  async powershell(script, timeout = 60000) {
    if (process.platform !== 'win32') throw new Error('CA驱动管理仅支持Windows');
    const { stdout } = await execute('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(`$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ${HELPERS}\n${script}`)], { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 });
    return stdout.replace(/^\uFEFF/, '').trim();
  }
  plan(p) {
    const fixedVendor = vendorProfile(p);
    return { ...p, installDirectory: expand(p.installDirectory), detectFile: expand(p.detectFile), uninstallFile: expand(p.uninstallFile), cleanupDirs: p.cleanupDirs.map(expand), ...(fixedVendor ? {
      verificationFiles: (fixedVendor.verificationFiles || []).map(expand),
      verificationRegistry: fixedVendor.verificationRegistry || [],
      verificationDirs: (fixedVendor.verificationDirs || []).map(expand),
      verificationUninstallKeys: fixedVendor.verificationUninstallKeys || [],
      ...(fixedVendor.gdcaWizard ? { expectedDisplayVersion: fixedVendor.expectedDisplayVersion, wizard: { ...p.wizard, gdcaWizard: true } } : {}),
      ...(fixedVendor.detectSha256 ? { detectSha256: fixedVendor.detectSha256, wizard: { ...p.wizard, confirmSzcaPrerequisites: true } } : {})
    } : {}) };
  }
  async inspect(p) {
    const plan = this.plan(p);
    const detect = plan.detectSha256
      ? '$installed=Test-HuizhouCaInstalled $p;'
      : '$installed=(Get-Product $p.productCode); if($p.uninstallKey -and (Get-Product $p.uninstallKey)){$installed=$true}; if($p.detectFile -and (Test-Path -LiteralPath $p.detectFile)){$installed=$true};';
    const script = `$p=ConvertFrom-Json ${psQuote(JSON.stringify(plan))}; ${plan.expectedDisplayVersion ? 'Assert-GdcaVersion $p;' : ''} ${detect} $residue=$false; foreach($folder in @($p.cleanupDirs)+@($p.verificationDirs)|Where-Object {$_}){if(Test-Path -LiteralPath $folder){$residue=$true}}; foreach($file in $p.verificationFiles){if(Test-Path -LiteralPath $file){$residue=$true}}; foreach($key in @($p.cleanupRegistry)+@($p.verificationRegistry)|Where-Object {$_}){if(Test-Path -LiteralPath $key){$residue=$true}}; @{installed=[bool]$installed;residue=[bool]$residue}|ConvertTo-Json -Compress`;
    const result = JSON.parse(await this.powershell(script));
    if (p.type === 'bundle' && result.installed) result.installed = (await this.powershell(compatSource + '\nGet-DongguanApiHealth (ConvertFrom-Json ' + psQuote(JSON.stringify(plan)) + ')')) === 'True';
    return result;
  }
  async admin(script) {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rpa-ca-'));
    const result = path.join(temporary, 'result.json');
    try {
      // Resolve user paths and HKCU before elevation, including RunAs with another administrator.
      const sid = await this.powershell('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
      const body = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ${HELPERS}\n$currentUserRoot=${psQuote('Registry::HKEY_USERS\\' + sid)}; try {$value=& {${script}}; @{ok=$true;data=$value}|ConvertTo-Json -Depth 8 -Compress|Set-Content -LiteralPath ${psQuote(result)} -Encoding UTF8} catch {@{ok=$false;error=$_.Exception.Message}|ConvertTo-Json -Compress|Set-Content -LiteralPath ${psQuote(result)} -Encoding UTF8; exit 1}`;
      const helper = path.join(temporary, 'operation.ps1');
      await fs.writeFile(helper, '\uFEFF' + body, 'utf8');
      const outer = `$p=Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass','-File',${psQuote('"' + helper + '"')}) -WindowStyle Hidden -Verb RunAs -PassThru; $p.WaitForExit(); $p.ExitCode`;
      await this.powershell(outer, 45 * 60 * 1000);
      const response = JSON.parse((await fs.readFile(result, 'utf8')).replace(/^\uFEFF/, ''));
      if (!response.ok) throw new Error(response.error);
      return response.data;
    } catch (error) { throw new Error(`CA驱动操作未完成：${error.message.includes('CA驱动') ? error.message : error.code === 'ENOENT' ? '管理员授权被取消或安装程序未返回结果' : error.killed ? '等待超时，请确认安装程序状态后刷新' : String(error.message).slice(0, 300)}`); }
    finally { await fs.rm(temporary, { recursive: true, force: true }); }
  }
  async execute(p, action, installer) {
    assertCaSafe(p, action);
    const plan = this.plan(p);
    if (p.type === 'bundle') {
      if (!compatProfile(p)) throw new Error('未知兼容接口配置');
      if (action === 'uninstall') { await this.cleanup(p); return { code: 0 }; }
      return this.installCompatBundle(plan, installer);
    }
    const file = p.type === 'msi' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'msiexec.exe') : action === 'install' ? installer : plan.uninstallFile;
    const args = p.type === 'msi' ? [action === 'install' ? '/i' : '/x', action === 'install' ? installer : p.productCode, ...(action === 'install' ? p.installArgs : p.uninstallArgs), ...(p.automatic ? ['/qn'] : []), '/norestart', 'REBOOT=ReallySuppress'] : [...(action === 'install' ? p.installArgs : p.uninstallArgs)];
    if (action === 'install' && plan.installDirectory) {
      if (p.installerKind === 'qt-ifw') args.push('--root', plan.installDirectory);
      else args.push('/DIR=' + plan.installDirectory);
    }
    if (p.installerKind === 'inno' && !args.some(arg => /^\/norestart$/i.test(arg))) args.push('/NORESTART');
    const quote = value => '"' + String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"';
    const argumentsText = args.map(quote).join(' ');
    const useGdcaImages = plan.wizard?.gdcaWizard && action === 'install';
    const gdcaSource = useGdcaImages ? require('node:fs').readFileSync(path.join(__dirname, 'ca-gdca-wizard.cs'), 'utf8') : '';
    const setupGuard = "Add-Type -TypeDefinition @'\n" + nativeGuard + '\n' + gdcaSource + "\n'@" +
      (useGdcaImages ? ' -ReferencedAssemblies System.Drawing; $gdcaButtons=ConvertFrom-Json ' + psQuote(JSON.stringify(require('./ca-gdca-buttons.json'))) : '') +
      ";\n[CaNoReboot]::Initialize(); if(![CaNoReboot]::ExitWindowsBlocked()){throw '无法建立禁止重启保护，未启动安装程序'};\n";
    const invoke = p.wizard?.enabled
      ? wizardSource + '\nInvoke-CaWizardLoop $child $plan.wizard ' + psQuote(action)
      : '$child.WaitForExit(); @{code=[int]$child.ExitCode;rebootBlocked=[CaNoReboot]::ExitWindowsBlocked()}';
    const verifyHuizhou = !plan.detectSha256 ? '' : action === 'uninstall'
      ? "if(!(Test-HuizhouCaInstalled $plan)){throw '未找到已核实的惠州公积金CA卸载程序'}; "
      : "if(Test-HuizhouCaInstalled $plan){throw '惠州公积金CA已安装，请刷新状态'}; ";
    const script = '$plan=ConvertFrom-Json ' + psQuote(JSON.stringify(plan)) + '; $roots=@($plan.cleanupDirs|ForEach-Object{Assert-PlainPath $_}); ' + verifyHuizhou + (plan.expectedDisplayVersion ? 'Assert-GdcaVersion $plan; ' : '') + (action === 'uninstall' ? 'Stop-OwnedProcesses $roots; ' : 'Assert-CaPrerequisites $plan; ') + '$target=Assert-PlainPath ' + psQuote(file) + '; ' + (action === 'install' ? "if((Get-CaSha256 $target) -ne " + psQuote(p.installerSha256 || p.sha256) + "){throw '安装前文件校验失败'}; " : '') + setupGuard + '$start=[Diagnostics.ProcessStartInfo]::new(); $start.FileName=$target; $start.Arguments=' + psQuote(argumentsText) + '; $start.WorkingDirectory=[IO.Path]::GetDirectoryName($target); $start.UseShellExecute=$false; $start.CreateNoWindow=' + (p.automatic && (!p.wizard?.enabled || p.installerKind === 'qt-ifw') ? '$true' : '$false') + '; $child=[Diagnostics.Process]::Start($start);\n' + invoke;
    return this.admin(script);
  }
  async installCompatBundle(plan, installer) {
    const guard = "Add-Type -TypeDefinition @'\n" + nativeGuard + "\n'@;\n[CaNoReboot]::Initialize(); if(![CaNoReboot]::ExitWindowsBlocked()){throw '禁止重启保护未建立'};\n";
    return this.admin(guard + compatSource + '\nInstall-DongguanApi (ConvertFrom-Json ' + psQuote(JSON.stringify(plan)) + ') ' + psQuote(installer));
  }
  async cleanupPlans(packages) {
    const shortcutRoots = JSON.parse(await this.powershell("ConvertTo-Json -InputObject @([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('StartMenu'),[Environment]::GetFolderPath('CommonDesktopDirectory'),[Environment]::GetFolderPath('CommonStartMenu')) -Compress"));
    const pathVariables = Object.fromEntries(['APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'USERPROFILE'].map(key => [key, expand('%' + key + '%')]));
    return packages.map(p => ({ ...this.plan(p), shortcutRoots: [...new Set(shortcutRoots.filter(Boolean))], pathVariables,
      // Vendor USBKey uninstaller owns these child drivers. Check them as well,
      // but never force-delete their files or substitute for their uninstallers.
      ...(compatProfile(p) && p.id === 'dg-compat-usb' ? {
        verificationDirs: ['%PROGRAMFILES(X86)%\\SZCA\\Excelsecu SZCA', '%PROGRAMFILES(X86)%\\SZCA\\ePass3000GM_SZCA'].map(expand),
        verificationUninstallKeys: ['{B9767680-7418-45aa-BF10-C5A4CA09F0BF}', 'ePass3003-8DC4-43AA-B741476FE100_3000GM']
      } : {})
    }));
  }
  async verifyRemoved(packages) {
    const plans = await this.cleanupPlans(packages);
    return this.admin(cleanupSource + '\n$plans=ConvertFrom-Json ' + psQuote(JSON.stringify(plans)) + '; $reports=@(); for($sample=0;$sample -lt 3;$sample++){$reports=@(); foreach($plan in $plans){$reports+=Get-CaRemovalReport $plan}; if(@($reports|Where-Object {$_.residue}).Count){return ,$reports}; if($sample -lt 2){Start-Sleep -Milliseconds 500}}; return ,$reports');
  }
  async cleanup(p) {
    assertCaSafe(p);
    const [plan] = await this.cleanupPlans([p]);
    if (p.vendorOnlyCleanup) return this.admin(cleanupSource + '\n$plan=ConvertFrom-Json ' + psQuote(JSON.stringify(plan)) + '; Clear-CaEmptyDirectories $plan.cleanupDirs; Get-CaRemovalReport $plan');
    const script = '$plan=ConvertFrom-Json ' + psQuote(JSON.stringify(plan)) + '; $roots=@($plan.cleanupDirs|ForEach-Object{Assert-PlainPath $_}); Clear-CaOwnedIntegration $plan; Stop-OwnedProcesses $roots; foreach($root in $roots){if(Test-Path -LiteralPath $root -ErrorAction Stop){foreach($child in @(Get-ChildItem -LiteralPath $root -Force -Recurse -ErrorAction Stop)){if($child.Attributes -band [IO.FileAttributes]::ReparsePoint){throw \'残留目录包含链接，已停止清理\'}}; Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop}}; foreach($key in $plan.cleanupRegistry){$target=Get-CaRegistryPath $key; if(Test-Path -LiteralPath $target -ErrorAction Stop){Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction Stop}}; return (Get-CaRemovalReport $plan)';
    return this.admin(cleanupSource + '\n' + script);
  }
}
module.exports = { CaWindows, expand, HELPERS };
