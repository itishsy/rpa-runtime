const ukeyModel = { platformId: '', data: null, loading: false, error: '', filters: { page: 1 }, generation: 0 };
function ukeyView() {
  return `${heading('UKey挂载', '查询云后台UKey，挂载到本机使用。', button('ukey-refresh', '查询列表', 'refresh'))}<div id="ukey-context" class="active-context"></div><div id="ukey-error" class="error-strip" role="status" hidden></div><section class="card"><form id="ukey-filter" class="ukey-filter"><input class="input" name="keyword" placeholder="搜索单位、申报账号" aria-label="搜索UKey"><button class="button" type="submit">查询</button></form><div class="platform-table-wrap"><table class="table ukey-table"><thead><tr><th>单位 / 申报账号</th><th>申报系统</th><th>设备 / Bus ID</th><th>状态 / 使用人</th><th>操作</th></tr></thead><tbody id="ukey-table"></tbody></table></div><div id="ukey-empty" class="empty"></div><div class="ukey-pagination"><span id="ukey-total"></span>${button('ukey-prev', '上一页')}${button('ukey-next', '下一页')}</div></section><section id="ukey-mounted" class="card" hidden></section><div class="bottom-tip">${icon('info')}本机需安装USB/IP客户端及驱动，usbip.exe需加入PATH。挂载需要能够访问设备主机；重新插拔会先断开本机连接，完成后需重新挂载。</div>`;
}
async function loadUkeys() {
  const platformId = state.currentPlatform?.id || '';
  if (!platformId || ukeyModel.loading) return;
  const generation = ++ukeyModel.generation;
  ukeyModel.loading = true; ukeyModel.error = ''; ukeyModel.platformId = platformId;
  renderUkeys();
  try {
    const data = await api.queryUkeys(ukeyModel.filters);
    if (generation !== ukeyModel.generation || data.platformId !== state.currentPlatform?.id) return;
    ukeyModel.data = data;
    const form = $('#ukey-filter');
    if (form) {
      for (const [key, value] of Object.entries(ukeyModel.filters)) if (form.elements[key]) form.elements[key].value = value;
    }
  } catch (error) { if (generation === ukeyModel.generation) ukeyModel.error = error.message; }
  finally { if (generation === ukeyModel.generation) { ukeyModel.loading = false; if (page === 'ukey') renderUkeys(); } }
}
function renderUkeys() {
  if (!$('#ukey-table')) return;
  const platformId = state.currentPlatform?.id || '';
  if (ukeyModel.platformId !== platformId) {
    ++ukeyModel.generation; Object.assign(ukeyModel, { platformId, loading: false, data: null, error: '', filters: { page: 1 } });
  }
  const data = ukeyModel.data;
  const mounted = state.ukeyMounted || [];
  const locked = !!(state.busy && state.busy !== '同步运行状态') || ukeyModel.loading;
  const action = (name, text, id, owner, disabled = false) => `<button class="button ${name === 'disconnect' ? 'danger' : ''}" data-action="ukey-${name}" data-id="${escapeHtml(id)}" data-platform="${escapeHtml(owner)}" ${locked || disabled ? 'disabled' : ''}>${text}</button>`;
  $('#ukey-context').innerHTML = platformId ? `${icon('globe')}<span>${escapeHtml(state.currentPlatform.name)} · ${escapeHtml(state.currentPlatform.username)}</span>` : `请先添加并选择云后台服务。${button('manage-backends', '添加云后台服务', '', 'link')}`;
  $('#ukey-error').hidden = !ukeyModel.error; $('#ukey-error').textContent = ukeyModel.error;
  $('#ukey-table').innerHTML = (data?.rows || []).map(row => {
    const local = mounted.find(r => r.platformId === platformId && String(r.id) === String(row.id));
    const owned = data.userId != null && row.userConnectionId != null && String(data.userId) === String(row.userConnectionId);
    const minutes = row.leftoverTime == null || row.leftoverTime === '' ? NaN : Number(row.leftoverTime);
    const expired = Number(row.status) === 2 && Number.isFinite(minutes) && minutes <= 0;
    const status = local?.state || (expired ? '占用已超时' : ({ 1: '可用', 2: '使用中', 3: '不可用', 4: '未插入' })[row.status] || '未知');
    const time = Number.isFinite(minutes)
      ? minutes < 0 ? ' · 已超时 ' + escapeHtml(Math.abs(minutes)) + ' 分钟'
        : minutes === 0 ? ' · 占用已到期' : ' · 剩余 ' + escapeHtml(minutes) + ' 分钟'
      : '';
    return `<tr><td><strong>${escapeHtml(row.companyName || row.appName || '—')}</strong><small class="ca-sub">${escapeHtml(row.declareAccount || '—')}</small></td><td>${escapeHtml(row.declareSystemName || row.declareSystem || '—')}</td><td>${escapeHtml(row.hostName || row.hostIpAddress || '—')}<small class="ca-sub">${escapeHtml(row.busId || '—')}</small></td><td><span class="tag ${local?.state === '已挂载' ? 'green' : ''}">${escapeHtml(status)}</span>${local?.error ? `<small class="ca-sub">${escapeHtml(local.error)}</small>` : ''}<small class="ca-sub">${escapeHtml(row.userConnectionName || '')}${time}</small></td><td><div class="platform-actions">${action('mount', '挂载', row.id, platformId, !!local || Number(row.status) !== 1)}${action('renew', '续期', row.id, platformId, local ? local.state !== '已挂载' : !owned)}${action('disconnect', local?.state === '已释放，远端待确认' ? '重试解绑' : '断开', row.id, platformId, !local && !owned)}${action('replug', '重新插拔', row.id, platformId, !row.deviceIpAddress || !row.port || Number(row.status) === 2 && !local && !owned)}</div></td></tr>`;
  }).join('');
  $('#ukey-empty').hidden = !!data?.rows.length;
  $('#ukey-empty').textContent = ukeyModel.loading ? '正在查询…' : !platformId ? '请先选择云后台账号' : data ? '暂无符合条件的UKey' : '点击“查询列表”获取当前账号的UKey';
  $('#ukey-total').textContent = data ? `共 ${data.total} 条 · 第 ${data.page} 页` : '';
  $('[data-action="ukey-prev"]').disabled = locked || !data || data.page <= 1;
  $('[data-action="ukey-next"]').disabled = locked || !data || data.page * 20 >= data.total;
  $('[data-action="ukey-refresh"]').disabled = locked || !platformId;
  for (const el of $('#ukey-filter').elements) el.disabled = locked || !platformId;
  $('#ukey-mounted').hidden = !mounted.length;
  $('#ukey-mounted').innerHTML = '<div class="card-header"><h2>本机挂载记录</h2><span class="muted">关闭客户端后保留记录，可继续断开</span></div>' + mounted.map(r => `<div class="ukey-local"><span>${escapeHtml(state.platforms.find(p => p.id === r.platformId)?.name || '原云后台账号')} · ${escapeHtml(r.name)} · ${escapeHtml(r.account)} <span class="tag">${escapeHtml(r.state)}</span>${r.error ? `<small class="ca-sub">${escapeHtml(r.error)}</small>` : ''}</span>${action('disconnect', r.state === '已释放，远端待确认' ? '重试解绑' : '断开', r.id, r.platformId)}</div>`).join('');
}
document.addEventListener('submit', event => {
  if (event.target.id !== 'ukey-filter') return;
  event.preventDefault(); ukeyModel.filters = { ...Object.fromEntries(new FormData(event.target)), page: 1 }; void loadUkeys();
});
document.addEventListener('click', async event => {
  const target = event.target.closest('[data-action^="ukey-"]'); if (!target || target.disabled) return;
  const action = target.dataset.action.slice(5);
  if (action === 'refresh') { void loadUkeys(); return; }
  if (action === 'prev' || action === 'next') { ukeyModel.filters.page = (ukeyModel.data?.page || 1) + (action === 'next' ? 1 : -1); void loadUkeys(); return; }
  const labels = { mount: '挂载', renew: '续期', disconnect: '断开', replug: '重新插拔' };
  if (!labels[action]) return;
  if (!await confirm(labels[action] + 'UKey', action === 'replug' ? '将断开本机连接并重启远端设备端口，完成后需重新挂载。' : `确认${labels[action]}所选UKey？`)) return;
  let operationError = '';
  ukeyModel.error = '';
  try { const result = await api.operateUkey(target.dataset.platform, target.dataset.id, action); toast(result.message); }
  catch (error) { operationError = error.message; toast(error.message, true); }
  finally {
    if (page === 'ukey') {
      await loadUkeys();
      if (operationError) ukeyModel.error = operationError + (ukeyModel.error ? '；刷新列表失败：' + ukeyModel.error : '');
      renderUkeys();
    }
  }
});
