'use strict';
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { atomicWrite, read } = require('./config');
const AdmZip = require('adm-zip');
const { CaWindows } = require('./ca-windows');
const { caSafetyReason, caInstallBlock, assertCaSafe, compatProfile, vendorProfile, upgradeCompatProfile, upgradeHuizhouProfile, isPinnedCaHttpSource } = require('./ca-safety');
const { safePath } = require('./files');
const GUID = /^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i;
const retiredCaIds = new Set(['dongguan-gjj', 'dongguan-gjj-compat']);
function validateDir(value) {
  if (typeof value !== 'string' || !/^%(APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\))%\\[^\\%:*?"<>|.][^%:*?"<>|]*$/i.test(value) || value.split('\\').some(p => p === '..' || p === '.' || !p.trim() || /[. ]$/.test(p) || p.includes('~') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw new Error('清理目录必须限定在应用数据或程序目录内的专用子目录');
  const leaf = value.split('\\')[1].toLowerCase();
  if (['microsoft', 'windows', 'common files', 'packages', 'temp', 'programs', 'certificates', 'crypto', 'systemcertificates', 'package cache', 'application data', 'all users', 'desktop', 'start menu', 'startup', 'documents', 'downloads'].includes(leaf) || /^(microsoft|windows)/i.test(leaf)) throw new Error('不能清理系统、公共程序或证书目录');
  return value;
}
function validateRegistry(value) {
  if (typeof value !== 'string' || !/^HK(CU|LM):\\Software\\[^:*?\r\n]+$/i.test(value) || value.includes('..')) throw new Error('注册表清理仅支持专用厂商 Software 子项');
  const segments = value.split('\\').slice(2);
  if (/^WOW6432Node$/i.test(segments[0])) {
    if (!/^HKLM:/i.test(value)) throw new Error('32位注册表项只支持HKLM Software视图');
    segments.shift();
  }
  if (segments.length < 2 || segments.some(s => !s.trim()) || /^(Microsoft|Classes|Policies|WOW6432Node)$/i.test(segments[0])) throw new Error('注册表清理需指定专用厂商下的产品子项');
  return value;
}
async function downloadAnonymous(url, destination, { onProgress = () => {}, sha256, fetchImpl = fetch, fallbackFetchImpl = fetch }) {
  const temporary = destination + '.download', limit = 512 * 1024 * 1024;
  const fatal = message => Object.assign(new Error(message), { retryable: false });
  const complete = async () => !!sha256 && (await checkCachedFile(temporary, sha256)).valid;
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      let offset = 0;
      try {
        const stat = await fs.lstat(temporary);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw fatal('CA临时缓存必须为512MB以内的普通文件');
        if (await complete()) { await fs.rename(temporary, destination); return; }
        offset = stat.size;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      let target = new URL(url), response;
      for (let redirects = 0; redirects <= 5; redirects++) {
        if ((target.protocol !== 'https:' && !(redirects === 0 && isPinnedCaHttpSource(target, sha256))) || target.username || target.password) throw fatal('CA下载必须使用HTTPS地址');
        const connection = new AbortController();
        const headerTimeout = setTimeout(() => connection.abort(new Error('CA下载连接超时')), 30000);
        try {
          response = await (attempt % 2 ? fallbackFetchImpl : fetchImpl)(target.href, {
            redirect: 'manual', credentials: 'omit', signal: AbortSignal.any([connection.signal, AbortSignal.timeout(15 * 60 * 1000)]),
            ...(offset ? { headers: { Range: `bytes=${offset}-` } } : {})
          });
        } finally { clearTimeout(headerTimeout); }
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        const location = response.headers.get('location'); await response.body?.cancel();
        if (!location) throw fatal('CA下载重定向缺少地址');
        if (redirects === 5) throw fatal('CA下载重定向过多');
        target = new URL(location, target);
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        if (response.status === 416) { await fs.rm(temporary, { force: true }); throw new Error('CA断点已失效，重新下载'); }
        throw Object.assign(new Error('CA下载失败（HTTP ' + response.status + '）'), { retryable: response.status >= 500 || [408, 429].includes(response.status) });
      }
      let total = Number(response.headers.get('content-length')) || 0;
      if (response.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
        if (!range || Number(range[1]) !== offset || Number(range[2]) < offset || Number(range[3]) <= Number(range[2])) {
          await response.body.cancel(); await fs.rm(temporary, { force: true }); throw new Error('CA续传范围无效，重新下载');
        }
        total = Number(range[3]);
      } else offset = 0; // Server ignored Range: replace the partial file, never append a full response.
      if (total > limit) { await response.body.cancel(); throw fatal('CA安装包不能超过512MB'); }
      let received = offset;
      const stream = Readable.fromWeb(response.body);
      stream.on('data', chunk => {
        received += chunk.length;
        if (received > limit) stream.destroy(fatal('CA安装包不能超过512MB'));
        onProgress({ received, total, attempt: attempt + 1 });
      });
      try { await pipeline(stream, createWriteStream(temporary, { flags: offset ? 'a' : 'w' })); }
      catch (error) {
        // Chromium may reject an incorrect Content-Length even after delivering the
        // complete archive. Only the pinned SHA-256 can establish completeness.
        if (error.retryable !== false && await complete()) { await fs.rename(temporary, destination); return; }
        throw error;
      }
      const verified = await complete();
      if (!verified && total && received < total) throw new Error('CA下载提前结束，保留断点继续下载');
      if (sha256 ? !verified : !received || total && total !== received) {
        await fs.rm(temporary, { force: true }); throw new Error('CA安装包为空、不完整或SHA-256校验失败');
      }
      await fs.rename(temporary, destination); return;
    } catch (error) {
      if (error.retryable === false) throw error;
      lastError = error;
      onProgress({ stage: 'retry', attempt: attempt + 1, received: 0, total: 0 });
    }
  }
  throw new Error('CA安装包下载未完成，已自动重试；再次操作将复用下载断点。' + (lastError?.message ? '原因：' + lastError.message.slice(0, 160) : ''));
}
function under(file, root) { return file.toLowerCase().startsWith(root.toLowerCase().replace(/\\+$/, '') + '\\'); }
async function checkCachedFile(file, expected) {
  let stat;
  try { stat = await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return { valid: false }; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('CA缓存路径必须是普通文件');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { valid: stat.size > 0 && hash.digest('hex') === expected.toLowerCase(), size: stat.size };
}
function validateCatalog(input) {
  if (!Array.isArray(input) || input.length > 100) throw new Error('驱动清单须为数组，最多100项');
  const ids = new Set(), roots = [];
  return input.map(item => {
    if (!item || !/^[a-z0-9][a-z0-9-]{0,63}$/i.test(item.id || '') || ids.has(item.id)) throw new Error('驱动标识无效或重复');
    ids.add(item.id);
    for (const key of ['region', 'system', 'name']) if (typeof item[key] !== 'string' || !item[key].trim() || item[key].length > 200) throw new Error('必须填写CA地区、适用系统和驱动名称');
    if (!Array.isArray(item.packages) || !item.packages.length || item.packages.length > 20) throw new Error('每项驱动需配置1至20个安装包');
    const packageIds = new Set();
    const packages = item.packages.map(p => {
      if (!p || !/^[a-z0-9-]{1,64}$/i.test(p.id || '') || packageIds.has(p.id) || !['msi', 'exe', 'bundle'].includes(p.type)) throw new Error('安装包标识或类型无效');
      packageIds.add(p.id);
      if (!/^[a-f0-9]{64}$/i.test(p.sha256 || '')) throw new Error('每个安装包必须配置SHA-256校验值');
      const url = new URL(p.url);
      if ((url.protocol !== 'https:' && !(isPinnedCaHttpSource(url, p.sha256) && vendorProfile(p))) || url.username || url.password || url.hash) throw new Error('下载地址必须为无凭据的HTTPS地址');
      if (typeof p.automatic !== 'boolean') throw new Error('必须标明是否支持自动安装');
      const installerKind = p.installerKind || '';
      if (installerKind && !['inno', 'qt-ifw'].includes(installerKind)) throw new Error('不支持的安装器类型');
      if (p.installDirectory && ((p.type !== 'bundle' && (p.type !== 'exe' || !['inno', 'qt-ifw'].includes(installerKind))) || !(p.cleanupDirs || []).includes(p.installDirectory))) throw new Error('安装目录必须为声明的专用目录');
      if (p.installDirectory) validateDir(p.installDirectory);
      if (p.minDotNetRelease !== undefined && (!Number.isInteger(p.minDotNetRelease) || p.minDotNetRelease < 378389 || p.minDotNetRelease > 9999999)) throw new Error('.NET Framework最低版本标识无效');
      if (p.uninstallKey && !/^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}_is1$/i.test(p.uninstallKey)) throw new Error('Inno卸载标识必须为产品GUID_is1');
      for (const key of ['installArgs', 'uninstallArgs']) if (!Array.isArray(p[key]) || p[key].length > 30 || p[key].some(a => typeof a !== 'string' || /[\r\n\0]/.test(a) || a.length > 1000)) throw new Error('安装参数必须是字符串数组');
      if ([...p.installArgs, ...p.uninstallArgs].some(a => /force.?restart|force.?reboot|reboot\s*=\s*(force|always)|norestart\s*=\s*0/i.test(a))) throw new Error('CA安装和卸载不允许配置强制重启参数');
      let wizard = null;
      if (p.wizard != null) {
        if (p.wizard.enabled !== true || !Array.isArray(p.wizard.windowTitles) || !p.wizard.windowTitles.length || p.wizard.windowTitles.length > 10 || p.wizard.windowTitles.some(t => typeof t !== 'string' || !t.trim() || t.length > 100 || /[\r\n]/.test(t))) throw new Error('向导自动确认需配置明确的窗口标题');
        const timeoutSeconds = p.wizard.timeoutSeconds ?? 900;
        if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 1800) throw new Error('向导等待时间须为30至1800秒');
        const ignoreProcessNames = p.wizard.ignoreProcessNames || [];
        if (!Array.isArray(ignoreProcessNames) || ignoreProcessNames.some(t => typeof t !== 'string' || !/^[a-z0-9_-]+\.exe$/i.test(t))) throw new Error('忽略进程名称无效');
        wizard = { enabled: true, windowTitles: p.wizard.windowTitles, timeoutSeconds, ignoreProcessNames };
      }
      if (p.archiveEntry && (typeof p.archiveEntry !== 'string' || p.archiveEntry.split(/[\\/]/).some(x => !x || x === '..' || x === '.') || /^[\\/]/.test(p.archiveEntry) || p.archiveEntry.includes(':') || !p.archiveEntry.toLowerCase().endsWith('.' + p.type) || !/^[a-f0-9]{64}$/i.test(p.installerSha256 || ''))) throw new Error('ZIP需提供有效安装程序路径和SHA-256');
      if (p.archiveEntryEncoding && (p.archiveEntryEncoding !== 'gb18030' || !p.archiveEntry)) throw new Error('ZIP文件名编码仅支持已声明安装程序的gb18030');
      const fixedVendor = vendorProfile(p);
      if ((p.type === 'bundle' || p.bundledInstaller || p.vendorOnlyCleanup) && !compatProfile(p) && !fixedVendor) throw new Error('兼容组件必须使用内置的固定安装配置');
      if (p.type === 'msi' && !GUID.test(p.productCode || '')) throw new Error('MSI需提供产品GUID，用于检测和卸载');
      if (p.type === 'exe' && p.automatic && !p.installArgs.length) throw new Error('自动安装EXE需提供已验证的静默参数');
      const cleanupDirs = (p.cleanupDirs || []).map(validateDir);
      for (const dir of cleanupDirs) {
        if (roots.some(r => (r.path.toLowerCase() === dir.toLowerCase() || under(r.path, dir) || under(dir, r.path)))) throw new Error('不同安装包不能配置重叠的清理目录');
        roots.push({ driver: item.id, path: dir });
      }
      for (const key of ['detectFile', 'uninstallFile']) if (p[key] && ((!fixedVendor && !cleanupDirs.some(dir => under(p[key], dir))) || p[key].includes('..') || /[%]/.test(p[key].replace(/^%[^%]+%/, '')) || /[\r\n:*?"<>|]/.test(p[key]))) throw new Error('检测文件和卸载程序必须位于已声明的专用目录内');
      if (p.type === 'exe' && (!p.detectFile || !p.uninstallFile || !/\.exe$/i.test(p.uninstallFile))) throw new Error('EXE需配置检测文件和专用卸载程序');
      return { id: p.id, name: String(p.name || item.name).slice(0, 200), type: p.type, bundledInstaller: p.bundledInstaller || '', vendorOnlyCleanup: !!p.vendorOnlyCleanup, url: p.url || '', sha256: p.sha256.toLowerCase(), archiveEntry: p.archiveEntry || '', archiveEntryEncoding: p.archiveEntryEncoding || '', installerSha256: p.installerSha256 || '', automatic: p.automatic, wizard, installerKind, minDotNetRelease: p.minDotNetRelease, installDirectory: p.installDirectory || '', uninstallKey: p.uninstallKey || '', installArgs: p.installArgs, uninstallArgs: p.uninstallArgs, productCode: p.productCode || '', detectFile: p.detectFile || '', uninstallFile: p.uninstallFile || '', cleanupDirs, cleanupRegistry: (p.cleanupRegistry || []).map(validateRegistry) };
    });
    return { id: item.id, name: item.name.trim(), region: item.region.trim(), system: item.system.trim(), notes: String(item.notes || '').slice(0, 2000), installNotice: String(item.installNotice || '').slice(0, 1000), packages };
  });
}
class CaManager {
  constructor({ userData, adapter = new CaWindows(), publish = () => {}, log = () => {}, bundledRoot = path.join(__dirname, '../assets/ca'), download = downloadAnonymous }) {
    Object.assign(this, { userData, adapter, publish, log, bundledRoot, download });
    this.file = path.join(userData, 'ca-catalog.json'); this.records = []; this.states = new Map();
  }
  async init() {
    const defaults = JSON.parse((await fs.readFile(path.join(this.bundledRoot, 'catalog.json'), 'utf8')).replace(/^\uFEFF/, ''));
    let source = JSON.parse((await read(this.file, JSON.stringify(defaults))).replace(/^\uFEFF/, ''));
    const builtinFile = path.join(this.userData, 'ca-builtins.json');
    const knownBuiltins = JSON.parse(await read(builtinFile, '["qingdao-gjj"]'));
    if (!Array.isArray(knownBuiltins)) throw new Error('内置CA清单版本记录无效');
    let migrated = false;
    if (Array.isArray(source)) {
      const retained = source.filter(record => !retiredCaIds.has(record?.id));
      if (retained.length !== source.length) { source = retained; migrated = true; }
    }
    if (Array.isArray(source)) for (const record of defaults) {
      if (record.id === 'dongguan-gjj-rpa' && source.some(existing => (existing.packages || []).some(p => record.packages.some(builtin => builtin.id === p.id && builtin.sha256 === p.sha256)))) continue;
      if (!knownBuiltins.includes(record.id) && !source.some(item => item.id === record.id)) { source.push(record); migrated = true; }
    }
    if (Array.isArray(source)) for (const record of source) for (const p of record.packages || []) {
      const upgraded = upgradeCompatProfile(p);
      if (upgraded) { Object.assign(p, upgraded); migrated = true; }
      const builtinRecord = defaults.find(item => item.id === record.id);
      const builtin = builtinRecord?.packages.find(item => item.id === p.id);
      const huizhouUpgrade = upgradeHuizhouProfile(p);
      if (huizhouUpgrade) {
        Object.assign(p, huizhouUpgrade);
        if (record.id === 'huizhou-gjj' && record.notes === '深圳CA数字证书EKEY管理工具 3.7.8.7。优先静默安装和卸载，自动确认已识别的厂商提示，禁止自动重启。') record.notes = builtinRecord.notes;
        migrated = true;
      }
      // HaiKey /S still starts an embedded JITCertToolkits WinRAR SFX.
      // Limit the upgrade to the fixed vendor package; clicks remain process-owned.
      if (p.id === 'nc-haitai' && vendorProfile(p) && p.wizard?.enabled && !p.wizard.windowTitles.includes('WinRAR self-extracting archive')) {
        p.wizard.windowTitles.push('WinRAR self-extracting archive'); migrated = true;
      }
      if (!Object.hasOwn(p, 'wizard') && builtin?.wizard && p.sha256 === builtin.sha256 && p.uninstallFile === builtin.uninstallFile) { p.wizard = builtin.wizard; migrated = true; }
      if (record.id === 'qingdao-gjj' && p.sha256 === builtin?.sha256 && p.wizard?.enabled && Array.isArray(p.wizard.ignoreProcessNames) && !p.wizard.ignoreProcessNames.includes('SDCACRWebServer.exe')) {
        p.wizard.ignoreProcessNames.push('SDCACRWebServer.exe'); migrated = true;
      }
    }
    this.records = validateCatalog(source);
    if (migrated) await atomicWrite(this.file, JSON.stringify(this.records, null, 2));
    await atomicWrite(builtinFile, JSON.stringify([...new Set([...knownBuiltins, ...defaults.map(item => item.id)])]));
    return this;
  }
  list() { return this.records.map(r => {
    const safetyBlock = r.packages.map(caSafetyReason).find(Boolean) || '';
    const installBlock = safetyBlock || r.packages.map(caInstallBlock).find(Boolean) || '';
    return { ...r, automatic: !installBlock && r.packages.every(p => p.automatic || p.wizard?.enabled), automationMode: installBlock ? 'blocked' : r.packages.every(p => p.automatic) ? 'silent' : r.packages.every(p => p.automatic || p.wizard?.enabled) ? 'wizard' : 'manual', packageCount: r.packages.length, ...(this.states.get(r.id) || { status: '未检测', detail: '' }), safetyBlock, installBlock };
  }); }
  async save(input) { if (Array.isArray(input) && input.some(record => retiredCaIds.has(record?.id))) throw new Error('东莞公积金两条历史安装项已移除，不能重新导入'); const records = validateCatalog(input); await atomicWrite(this.file, JSON.stringify(records, null, 2)); this.records = records; this.states.clear(); this.publish(); return records; }
  async inspect(record) { const states = []; for (const p of record.packages) states.push(await this.adapter.inspect(p)); return states; }
  async refresh({ isCurrent = () => true } = {}) {
    for (const record of this.records) {
      try { const states = await this.inspect(record); if (!isCurrent()) break; const installed = states.filter(s => s.installed).length; const previous = this.states.get(record.id) || {}; this.states.set(record.id, { ...previous, status: previous.cleanupVerified === false ? previous.rebootRequired ? '卸载待重启' : '未确认清理' : installed === states.length ? '已安装' : installed ? '部分安装' : states.some(s => s.residue) ? '有残留' : '未安装', detail: previous.detail || '' }); }
      catch (error) { if (!isCurrent()) break; this.states.set(record.id, { status: '检测失败', detail: error.message }); }
    }
    this.publish(); return this.list();
  }
  async prepare(p, progress = () => {}) {
    assertCaSafe(p, 'install');
    const installerHash = p.archiveEntry ? p.installerSha256.toLowerCase() : p.sha256;
    const installer = await safePath(this.userData, path.join('ca-cache', installerHash + '.' + p.type));
    const destination = p.archiveEntry ? await safePath(this.userData, path.join('ca-cache', p.sha256 + '.zip')) : installer;
    await fs.mkdir(path.dirname(destination), { recursive: true });
    progress({ stage: 'verify', received: 0, total: 0 });
    const cachedInstaller = await checkCachedFile(installer, p.archiveEntry ? p.installerSha256 : p.sha256);
    if (cachedInstaller.valid) {
      this.log(p.name + '：校验通过，复用本地安装包，无需下载');
      progress({ stage: 'cache', received: cachedInstaller.size, total: cachedInstaller.size });
      return installer;
    }
    await fs.rm(installer, { force: true });
    // Older releases named the extracted EXE after its archive hash. Reuse it after verification.
    if (p.archiveEntry && installerHash !== p.sha256) {
      const legacy = await safePath(this.userData, path.join('ca-cache', p.sha256 + '.' + p.type));
      const cachedLegacy = await checkCachedFile(legacy, installerHash);
      if (cachedLegacy.valid) {
        this.log(p.name + '：校验通过，复用旧版已下载的安装包，无需下载');
        progress({ stage: 'cache', received: cachedLegacy.size, total: cachedLegacy.size });
        return legacy;
      }
    }
    const cachedArchive = p.archiveEntry ? await checkCachedFile(destination, p.sha256) : { valid: false };
    if (cachedArchive.valid) this.log(p.name + '：复用已校验的本地压缩包');
    else {
      await fs.rm(destination, { force: true });
      progress({ stage: p.bundledInstaller ? 'cache' : 'download', received: 0, total: 0 });
      if (p.bundledInstaller) {
        const source = await safePath(this.bundledRoot, p.bundledInstaller);
        await fs.writeFile(destination, await fs.readFile(source));
        this.log(p.name + '：使用内置兼容组件，无需下载');
      } else await this.download(p.url, destination, { sha256: p.sha256, onProgress: bytes => progress({ ...bytes, stage: bytes.stage || 'download' }) });
      if (!(await checkCachedFile(destination, p.sha256)).valid) {
        await fs.rm(destination, { force: true });
        throw new Error('CA安装包校验失败，未执行安装');
      }
    }
    if (p.archiveEntry) {
      progress({ stage: 'extract', received: 0, total: 0 });
      const archive = new AdmZip(destination);
      const entries = p.archiveEntryEncoding === 'gb18030'
        ? archive.getEntries().filter(item => new TextDecoder('gb18030', { fatal: true }).decode(item.rawEntryName) === p.archiveEntry)
        : archive.getEntries().filter(item => item.entryName === p.archiveEntry);
      if (entries.length > 1) throw new Error('CA压缩包中指定安装程序重复，未执行安装');
      const entry = entries[0];
      if (!entry || entry.isDirectory || entry.header.size > 512 * 1024 * 1024) throw new Error('CA压缩包中未找到指定安装程序或文件过大');
      const bytes = entry.getData();
      if (createHash('sha256').update(bytes).digest('hex') !== p.installerSha256.toLowerCase()) throw new Error('CA压缩包内安装程序校验失败');
      const temporary = await safePath(this.userData, path.join('ca-cache', p.sha256 + '.' + p.type + '.extracting'));
      try { await fs.writeFile(temporary, bytes); await fs.rename(temporary, installer); }
      finally { await fs.rm(temporary, { force: true }); }
      return installer;
    }
    return destination;
  }
  async verifyUninstall(record) {
    if (typeof this.adapter.verifyRemoved !== 'function') throw new Error('卸载适配器未提供完整复查，不能确认已清理干净');
    const reports = await this.adapter.verifyRemoved(record.packages);
    if (!Array.isArray(reports) || reports.length !== record.packages.length || reports.some((report, index) => report.id !== record.packages[index].id || report.verified !== true || typeof report.residue !== 'boolean' || typeof report.installed !== 'boolean' || !Array.isArray(report.remaining))) throw new Error('卸载复查结果不完整，不能确认已清理干净');
    await atomicWrite(path.join(this.userData, 'ca-uninstall-last.json'), JSON.stringify({ region: record.id, checkedAt: new Date().toISOString(), reports }, null, 2));
    const failures = reports.filter(report => report.installed || report.residue || report.remaining.length);
    if (failures.length) throw new Error('卸载后仍有残留：' + failures.map(report => report.name + '：' + (report.remaining.map(item => item.kind + ' ' + item.item).join('、') || '程序仍被检测到')).join('；'));
    return reports;
  }
  async operate(id, action, progress = () => {}) {
    const record = this.records.find(r => r.id === id);
    if (!record || !['install', 'uninstall'].includes(action)) throw new Error('CA驱动或操作无效');
    for (const p of record.packages) assertCaSafe(p, action);
    const verb = action === 'install' ? '安装' : '卸载';
    this.states.set(id, { status: `${verb}中`, detail: '' }); this.publish();
    let reboot = false;
    try {
      // Verify all installation payloads before changing the machine.
      const prepared = new Map();
      if (action === 'install') for (const p of record.packages) if (!(await this.adapter.inspect(p)).installed) prepared.set(p.id, await this.prepare(p, data => progress({ ...data, component: p.name })));
      const packages = action === 'uninstall' ? [...record.packages].reverse() : record.packages;
      const uninstallErrors = [];
      for (const p of packages) {
        let canContinueUninstall = false;
        try {
        const before = await this.adapter.inspect(p);
        canContinueUninstall = action === 'uninstall' && !before.installed;
        if (action === 'install' && before.installed) continue;
        progress({ component: `${verb} ${p.name}`, stage: 'install' });
        if (action === 'install' || before.installed) {
          const result = await this.adapter.execute(p, action, prepared.get(p.id));
          if (result.wizardClicks) this.log(p.name + '：已自动确认向导 ' + result.wizardClicks + ' 次');
          if (result.code === 1641) { const error = new Error(p.name + ' 请求发起系统重启，已停止自动流程，请检查安装结果'); error.stopUninstall = true; throw error; }
          if (![0, 3010].includes(result.code)) throw new Error(`${p.name} ${verb}未完成（退出码 ${result.code}）`);
          canContinueUninstall = action === 'uninstall';
          const packageReboot = result.code === 3010;
          reboot ||= packageReboot || !!result.restartDeferred;
          if (action === 'uninstall' && reboot) {
            const pending = new Error(p.name + ' 需重启后重试清理；本次未重启，尚未确认卸载干净');
            pending.rebootRequired = true; throw pending;
          }
          const after = await this.adapter.inspect(p);
          if (action === 'install' && !after.installed && !packageReboot) throw new Error(`${p.name} 未通过安装检测，请检查安装向导或日志`);
          if (action === 'uninstall' && after.installed) throw new Error(`${p.name} 仍被检测为已安装${reboot ? '，请重启后重试清理' : '，请先完成卸载向导'}`);
        }
        if (action === 'uninstall') {
          await this.adapter.cleanup(p);
          const after = await this.adapter.inspect(p);
          if (after.installed || after.residue) throw new Error(`${p.name} 仍有残留，请查看日志后重试`);
          // Download cache is independent of installed driver residue; retain it for reinstalls.
        }
        } catch (error) {
          // Never launch another uninstaller while a failed/unknown wizard may still be open.
          if (!canContinueUninstall || error.rebootRequired || error.stopUninstall) throw error;
          uninstallErrors.push(p.name + '：' + error.message);
          this.log(p.name + '：' + error.message + '；继续卸载其他组件，最终统一复查');
        }
      }
      if (action === 'uninstall') {
        try { await this.verifyUninstall(record); } catch (error) { uninstallErrors.push(error.message); }
        if (uninstallErrors.length) throw new Error(uninstallErrors.join('；'));
        this.states.set(id, { status: '未安装', detail: '', cleanupVerified: true });
      } else await this.refresh();
      const detail = reboot ? '需稍后重启Windows才能完全生效，本次未重启' : action === 'uninstall' ? '已卸载，适配范围内的文件、注册表、进程、服务、启动项、计划任务和快捷方式已通过整体验证；下载缓存保留' : '全部安装包已通过安装检测';
      this.states.set(id, { ...this.states.get(id), detail, rebootRequired: reboot });
      this.log(`${record.name}：${detail}`); return { message: detail, rebootRequired: reboot };
    } catch (error) { this.states.set(id, { status: error.rebootRequired ? '卸载待重启' : `${verb}失败`, detail: error.message, rebootRequired: !!error.rebootRequired, ...(action === 'uninstall' ? { cleanupVerified: false } : {}) }); this.log(`${record.name}：${error.message}`); throw error; }
    finally { this.publish(); }
  }
}
module.exports = { CaManager, validateCatalog, validateDir, validateRegistry, downloadAnonymous };
