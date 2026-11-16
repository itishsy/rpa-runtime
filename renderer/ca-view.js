function caView() {
  return `${heading('CA驱动管理', '安装社保、公积金系统所需的证书驱动。', button('refresh-ca', '检测状态', 'refresh') + button('import-ca', '导入清单', 'download') + button('export-ca', '导出清单', 'upload'))}<div class="error-strip" id="page-error" role="status" hidden></div>${progress()}<section class="card"><div class="card-header"><h2>CA驱动 <span class="muted" id="ca-count"></span></h2><span class="muted">支持一个地区安装多个组件</span></div><div class="platform-table-wrap"><table class="table ca-table"><thead><tr><th>CA地区 / 驱动</th><th>适用系统</th><th>下载地址</th><th>自动安装</th><th>状态</th><th>操作</th></tr></thead><tbody id="ca-table"></tbody></table></div><div id="ca-empty" class="empty" hidden>尚未配置CA驱动，可导入地区驱动清单。</div></section><div class="bottom-tip">${icon('info')}卸载后会再次检查适配范围内的残留；检查失败、仍有残留或需重启时不会标记清理完成。安装包缓存保留供重装使用。向导自动确认仅操作本次安装程序，无法安全确认重启选项时暂停；不会主动重启系统。</div>`;
}
function renderCa() {
  const records = state.caDrivers || [];
  $('#ca-count').textContent = '(' + records.length + ')'; $('#ca-empty').hidden = !!records.length;
  const locked = !!state.busy;
  const lockReason = state.busy ? '正在' + state.busy : '';
  $('#ca-table').innerHTML = records.map(item => `<tr data-ca-id="${escapeHtml(item.id)}"><td><strong>${escapeHtml(item.region)}</strong><small class="ca-sub">${escapeHtml(item.name)} · ${item.packageCount}个组件</small></td><td>${escapeHtml(item.system)}<small class="ca-sub" title="${escapeHtml(item.notes)}">${escapeHtml(item.notes)}</small></td><td>${item.packages.map(p => `<div class="ca-download"><span>${escapeHtml(p.name)}</span>${p.url ? `<button class="button link" data-action="ca-download" data-id="${escapeHtml(item.id)}" data-package="${escapeHtml(p.id)}" title="${escapeHtml(p.url)}" ${item.installBlock ? 'disabled' : ''}>${escapeHtml(p.url)}</button>` : '<small>内置安装包</small>'}</div>`).join('')}</td><td><span class="tag ${item.automatic ? 'green' : ''}">${item.installBlock ? '暂停安装' : item.automationMode === 'silent' ? '静默安装' : item.automationMode === 'wizard' ? '向导自动确认' : '需人工确认'}</span></td><td>${escapeHtml(item.status)}${item.rebootRequired ? '<small class="ca-sub">需重启Windows</small>' : ''}<small class="ca-sub" role="status">${escapeHtml(item.installBlock || item.detail)}</small></td><td><div class="platform-actions"><button class="button" data-action="ca-install" title="${escapeHtml(lockReason || item.installBlock || (item.status === '已安装' ? '已安装' : '安装CA驱动'))}" data-id="${escapeHtml(item.id)}" ${locked || item.installBlock || item.status === '已安装' ? 'disabled' : ''}>安装</button><button class="button danger" data-action="ca-uninstall" title="${escapeHtml(lockReason || item.safetyBlock || '卸载CA驱动')}" data-id="${escapeHtml(item.id)}" ${locked || item.safetyBlock || ['未检测', '检测失败', '未安装'].includes(item.status) ? 'disabled' : ''}>卸载</button></div></td></tr>`).join('');
  $('[data-action="refresh-ca"]').textContent = state.caRefreshing ? '正在检测…' : '检测状态';
  for (const action of ['refresh-ca', 'import-ca', 'export-ca']) $('[data-action="' + action + '"]').disabled = !!state.busy || (action === 'refresh-ca' && state.caRefreshing);
}
document.addEventListener('click', async event => {
  const navigation = event.target.closest('[data-page="ca"]');
  if (navigation) { queueMicrotask(() => api.refreshCa().catch(error => toast(error.message, true))); return; }
  const target = event.target.closest('[data-action]'); if (!target || target.disabled) return;
  const action = target.dataset.action;
  try {
    if (action === 'refresh-ca') { await api.refreshCa(); toast('CA驱动状态已刷新'); }
    else if (action === 'import-ca') { if (await api.importCaCatalog()) toast('CA驱动清单已导入'); }
    else if (action === 'export-ca') { if (await api.exportCaCatalog()) toast('CA驱动清单已导出'); }
    else if (action === 'ca-download') await api.openCaDownload(target.dataset.id, target.dataset.package);
    else if (action === 'ca-install' || action === 'ca-uninstall') {
      const item = state.caDrivers.find(row => row.id === target.dataset.id);
      const uninstall = action === 'ca-uninstall';
      const detail = uninstall ? '将依次卸载该地区的全部组件，并清理已适配的专用目录及注册表残留。' : '将校验并依次安装该地区的全部组件。' + (item.automationMode === 'wizard' ? ' 程序将自动确认向导并选择稍后重启。' : item.automatic ? '' : ' 请完成安装向导。');
      if (!await confirm((uninstall ? '卸载并清理：' : '安装：') + item.name, detail + (item.installNotice ? ' ' + item.installNotice : '') + ' Windows可能请求管理员授权。')) return;
      const result = await api.caOperate(item.id, uninstall ? 'uninstall' : 'install'); toast(result.message);
    }
  } catch (error) { toast(error.message, true); }
});
