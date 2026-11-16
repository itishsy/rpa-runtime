'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const execute = promisify(execFile);
const psQuote = value => `'${String(value).replace(/'/g, "''")}'`;

class Windows {
  constructor(config) { this.config = config; this.launchPid = null; }
  async powershell(script, elevated = false) {
    if (process.platform !== 'win32') throw new Error('机器人和设备进程操作仅支持 Windows');
    if (elevated) {
      const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rpa-process-'));
      const output = path.join(temporary, 'output.txt'), failure = path.join(temporary, 'error.txt');
      try {
        const inner = `$ErrorActionPreference='Stop'; try { $result=& { ${script} }; $result | Out-String | Set-Content -LiteralPath ${psQuote(output)} -Encoding UTF8; exit 0 } catch { $_.Exception.Message | Set-Content -LiteralPath ${psQuote(failure)} -Encoding UTF8; exit 1 }`;
        const encodedInner = Buffer.from(inner, 'utf16le').toString('base64');
        await this.powershell(`$adminProcess=Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',${psQuote(encodedInner)}) -WindowStyle Hidden -Verb RunAs -Wait -PassThru; if($adminProcess.ExitCode -ne 0){ throw '管理员进程操作失败' }`);
        return (await fs.readFile(output, 'utf8')).replace(/^\uFEFF/, '').trim();
      } catch (error) {
        const detail = await fs.readFile(failure, 'utf8').catch(() => '');
        throw new Error(detail.trim() || `管理员进程操作失败：${error.message}`);
      } finally { await fs.rm(temporary, { recursive: true, force: true }); }
    }
    const encoded = Buffer.from(`$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${script}`, 'utf16le').toString('base64');
    try {
      const { stdout } = await execute('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
      return stdout.replace(/^\uFEFF/, '').trim();
    } catch (error) {
      const detail = String(error.stderr || '').split(/\r?\n/).map(line => line.trim()).find(line => line && !line.startsWith('#') && !line.startsWith('+') && !line.startsWith('所在位置'));
      throw new Error(`Windows 进程操作失败：${detail ? detail.slice(0, 500) : error.killed ? '操作超时，请检查管理员授权或进程状态' : '请检查程序路径及权限'}`);
    }
  }
  async launch(file, elevated = false, { useConfiguredDebugToken = false } = {}) {
    const environment = useConfiguredDebugToken ? '$env:RPA_DEBUG_ACCESS_TOKEN=$null; ' : '';
    const output = await this.powershell(`${environment}$p=Start-Process -FilePath ${psQuote(file)} -WorkingDirectory ${psQuote(path.dirname(file))} -WindowStyle Hidden ${elevated ? '-Verb RunAs' : ''} -PassThru; $p.Id`);
    return Number(output);
  }
  async start() {
    const script = path.join(this.config.settings.workPath, 'startup.bat');
    this.launchPid = await this.launch(script, this.config.settings.runAsAdmin, { useConfiguredDebugToken: !!this.config.get?.('rpa.debug.access-token') });
  }
  async inventory() {
    const result = await this.powershell('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress', this.config.settings.runAsAdmin);
    return result ? [].concat(JSON.parse(result)) : [];
  }
  async kill(pids, { executorOnly = false } = {}) {
    const unique = [...new Set(pids)].filter(pid => Number.isInteger(pid) && pid > 4 && pid !== process.pid);
    if (!unique.length) return;
    await this.powershell(`$stopDeadline=[DateTime]::UtcNow.AddSeconds(15); foreach($processNumber in @(${unique.join(',')})){
      $targetProcess=$null
      try { $targetProcess=Get-Process -Id $processNumber -ErrorAction Stop }
      catch { if($_.FullyQualifiedErrorId -like 'NoProcessFoundForGivenId*'){continue}; throw }
      try {
        ${executorOnly ? "if($targetProcess.ProcessName -notin @('java','javaw','cmd')){continue}" : ''}
        try { Stop-Process -InputObject $targetProcess -Force -ErrorAction Stop }
        catch {
        # A parent may exit with its children between inventory and termination.
        # Ignore only a confirmed exit; permission and other failures still abort.
          if(!$targetProcess.HasExited){throw}
        }
        $remaining=[Math]::Max(0,[int]($stopDeadline-[DateTime]::UtcNow).TotalMilliseconds)
        if(!$targetProcess.WaitForExit($remaining)){throw '执行器进程未在15秒内退出，已取消后续操作'}
      }
      finally { $targetProcess.Dispose() }
    }; $true | Out-Null`, this.config.settings.runAsAdmin);
  }
  owned(processes) {
    const root = this.config.settings.workPath.toLowerCase().replace(/[\\/]+$/, '') + '\\';
    const found = new Set();
    for (const p of processes) {
      const exe = String(p.ExecutablePath || '').toLowerCase();
      const command = String(p.CommandLine || '').toLowerCase();
      if (p.ProcessId === process.pid || /rpa-runtime/i.test(p.Name)) continue;
      const runtime = /^(javaw?\.exe|chromedriver(?:360)?\.exe|iedriverserver\.exe|geckodriver\.exe|chrome\.exe|firefox\.exe|360se\.exe|pythonw?\.exe)$/i.test(p.Name);
      if (runtime && (exe.startsWith(root) || command.includes(root))) found.add(p.ProcessId);
      if (this.launchPid && p.ParentProcessId === this.launchPid && runtime) found.add(p.ProcessId);
      if (this.launchPid === p.ProcessId && /^cmd\.exe$/i.test(p.Name)) found.add(p.ProcessId);
    }
    let changed;
    do {
      changed = false;
      for (const p of processes) if (found.has(p.ParentProcessId) && !found.has(p.ProcessId) && p.ProcessId !== process.pid) { found.add(p.ProcessId); changed = true; }
    } while (changed);
    return processes.filter(p => found.has(p.ProcessId));
  }
  executorProcesses(processes) {
    const normalize = value => String(value || '').replaceAll('/', '\\').toLowerCase();
    const root = normalize(this.config.settings.workPath).replace(/\\+$/, '') + '\\';
    const robotJar = /(?:^|[\\\s"])rpa-robot(?:-[\w.-]+)?\.jar(?=$|[\s"])/;
    return processes.filter(item => {
      const command = normalize(item.CommandLine);
      if (/^javaw?\.exe$/i.test(item.Name)) {
        return robotJar.test(command) && (normalize(item.ExecutablePath).startsWith(root) || command.includes(root + 'rpa-robot') || (this.launchPid && item.ParentProcessId === this.launchPid));
      }
      return item.ProcessId === this.launchPid && /^cmd\.exe$/i.test(item.Name) && command.includes(root + 'startup.bat');
    });
  }
  async stop() {
    const list = this.executorProcesses(await this.inventory());
    await this.kill(list.map(process => process.ProcessId), { executorOnly: true });
    this.launchPid = null;
  }
  async clearBrowsers() {
    const list = this.owned(await this.inventory()).filter(p => /^(chrome|chromedriver|chromedriver360|IEDriverServer|firefox|geckodriver|360se)\.exe$/i.test(p.Name));
    await this.kill(list.map(p => p.ProcessId));
    return list.length;
  }
}

module.exports = { Windows, psQuote };
