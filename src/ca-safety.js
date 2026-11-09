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
function matchesCompatProfile(profile, p) {
  return ['id','type','sha256','bundledInstaller','installDirectory','detectFile','uninstallFile'].every(key => profile[key] === p[key]) && ['cleanupDirs','cleanupRegistry','installArgs','uninstallArgs'].every(key => JSON.stringify(profile[key]) === JSON.stringify(p[key])) && !!profile.vendorOnlyCleanup === !!p.vendorOnlyCleanup;
}
function compatProfile(p) {
  return require('./ca-compat-profiles.json').find(profile => matchesCompatProfile(profile, p));
}
function upgradeCompatProfile(p) {
  if (compatProfile(p)) return null;
  if (![...require('./ca-compat-profiles-v1.json'), ...require('./ca-compat-profiles-v2.json')].some(profile => matchesCompatProfile(profile, p))) return null;
  const current = require('./ca-compat-profiles.json').find(profile => profile.id === p.id);
  return current ? { ...structuredClone(current), name: p.name || current.name } : null;
}
function caSafetyReason(p) {
  if (compatProfile(p)) return '';
  const affectedUninstaller = /\\szca\\szca certificate management tool\\unins000\.exe$/i.test(String(p.uninstallFile || '').replaceAll('/', '\\'));
  return affectedUninstaller || [p.sha256, p.installerSha256].some(hash => blockedHashes.has(String(hash || '').toLowerCase())) ? reason : '';
}
function assertCaSafe(p) { const message = caSafetyReason(p); if (message) throw new Error(message); }
module.exports = { caSafetyReason, assertCaSafe, compatProfile, upgradeCompatProfile };
