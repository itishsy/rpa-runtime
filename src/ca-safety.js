'use strict';

// Runtime policy, deliberately separate from the editable/importable driver catalog.
// This vendor bundle was present during a confirmed SYSTEM_SERVICE_EXCEPTION crash.
const blockedHashes = new Set([
  '69cfeceadb15c35e26394cf955b5fb85a45ee676369f6f44c36386ead79b7e65',
  'aeb1f279c904550128f118b41f7f3c14881e10e3fd5c31ae44d0cb3a9666351b',
  'f37d2f7a85d2db7a523d2aec7da5dc94f39981c4200b92af55dc4f0d54408577',
  '897970d3d3e6f031bd3dd0cfec2d8a2a269483eb1db80250a6024bd62414aa2d',
  'e02c22c4c15c96c8e2044cc47fcd41afc2e269854ab608c93ea736144e10970e'
]);
const reason = '东莞公积金当前驱动包安装期间发生过系统蓝屏重启（0x0000003B），已暂停此包的安装、卸载和清理；需更换兼容安装包并验证后再开放。';
const vendorProfiles = require('./ca-vendor-profiles.json');
const huizhou = vendorProfiles.find(profile => profile.id === 'hz-szca');

function isPinnedCaHttpSource(url, sha256) {
  return url.href === huizhou.url && String(sha256 || '').toLowerCase() === huizhou.sha256;
}
function matchesCompatProfile(profile, p) {
  return ['id','type','sha256','bundledInstaller','installDirectory','detectFile','uninstallFile'].every(key => profile[key] === p[key]) && ['cleanupDirs','cleanupRegistry','installArgs','uninstallArgs'].every(key => JSON.stringify(profile[key]) === JSON.stringify(p[key])) && !!profile.vendorOnlyCleanup === !!p.vendorOnlyCleanup;
}
function compatProfile(p) {
  return require('./ca-compat-profiles.json').find(profile => matchesCompatProfile(profile, p));
}
function vendorProfile(p) {
  if (p.bundledInstaller) return undefined;
  return vendorProfiles.find(profile =>
    ['id','type','url','sha256','detectFile','uninstallFile','automatic','vendorOnlyCleanup'].every(key => profile[key] === p[key]) &&
    ['installDirectory','installerKind','archiveEntry','archiveEntryEncoding','installerSha256','productCode','uninstallKey'].every(key => (profile[key] || '') === (p[key] || '')) &&
    ['installArgs','uninstallArgs','cleanupDirs','cleanupRegistry'].every(key => JSON.stringify(profile[key]) === JSON.stringify(p[key])) &&
    (!(profile.detectSha256 || profile.gdcaWizard) || (p.wizard?.enabled === true &&
      ['windowTitles','timeoutSeconds','ignoreProcessNames'].every(key => JSON.stringify(profile.wizard[key]) === JSON.stringify(p.wizard[key])))));
}
function upgradeCompatProfile(p) {
  if (compatProfile(p)) return null;
  if (![...require('./ca-compat-profiles-v1.json'), ...require('./ca-compat-profiles-v2.json')].some(profile => matchesCompatProfile(profile, p))) return null;
  const current = require('./ca-compat-profiles.json').find(profile => profile.id === p.id);
  return current ? { ...structuredClone(current), name: p.name || current.name } : null;
}
function upgradeHuizhouProfile(p) {
  const oldInstallArgs = ['/LANG=chs', '/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/RESTARTEXITCODE=3010'];
  if (p.id !== huizhou.id || p.automatic !== true || JSON.stringify(p.installArgs) !== JSON.stringify(oldInstallArgs)) return null;
  const update = { automatic: huizhou.automatic, installArgs: [...huizhou.installArgs] };
  return vendorProfile({ ...p, ...update }) === huizhou ? update : null;
}
function caSafetyReason(p) {
  const fixedVendor = vendorProfile(p);
  if (vendorProfiles.some(profile => profile.id === p.id || profile.sha256 === p.sha256 ||
    (profile.installerSha256 && profile.installerSha256 === p.installerSha256)) && !fixedVendor) return 'CA系统组件必须使用内置固定安装与卸载配置';
  if (compatProfile(p)) return '';
  const affectedUninstaller = /\\szca\\szca certificate management tool\\unins000\.exe$/i.test(String(p.uninstallFile || '').replaceAll('/', '\\'));
  return (affectedUninstaller && fixedVendor !== huizhou) || [p.sha256, p.installerSha256].some(hash => blockedHashes.has(String(hash || '').toLowerCase())) ? reason : '';
}
function caInstallBlock(p) {
  const hashes = [p.sha256, p.installerSha256].map(hash => String(hash || '').toLowerCase());
  if (hashes.includes(huizhou.sha256) || p.id === huizhou.id) return '惠州公积金 CA 安装时有蓝屏重启报告，已暂停此安装包，等待确认崩溃原因。';
  return '';
}
function assertCaSafe(p, action) {
  const message = caSafetyReason(p) || (action === 'install' ? caInstallBlock(p) : '');
  if (message) throw new Error(message);
}
module.exports = { caSafetyReason, caInstallBlock, assertCaSafe, compatProfile, vendorProfile, upgradeCompatProfile, upgradeHuizhouProfile, isPinnedCaHttpSource };
