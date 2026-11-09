'use strict';

const api = window.runtime;
let state, page = 'overview', settingsTab = 'general', paused = false, frozenLogs = [], confirmResolve;
const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const icons = {
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="11" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="18" width="7" height="3" rx="1"/>',
  package: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="M3 8v9l9 5 9-5V8M12 13v9M7.5 5.5l9 5"/>',
  tool: '<path d="M14 6a5 5 0 0 0-6.4 6.4L3 17a2.8 2.8 0 0 0 4 4l4.6-4.6A5 5 0 0 0 18 10l-3 3-4-4 3-3Z"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  settings: '<path d="m9 3-.7 2.5-2.2 1L3.8 6 2.3 9l1.8 1.7v2.6L2.3 15l1.5 3 2.3-.5 2.2 1L9 21h6l.7-2.5 2.2-1 2.3.5 1.5-3-1.8-1.7v-2.6L21.7 9l-1.5-3-2.3.5-2.2-1L15 3Z"/><circle cx="12" cy="12" r="3"/>',
  monitor: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  user: '<circle cx="12" cy="8" r="3"/><path d="M5 20v-2a7 7 0 0 1 14 0v2"/>',
  chevron: '<path d="m8 10 4 4 4-4"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 10-8 10S4 17 4 12V6Z"/><path d="m8 12 3 3 5-6"/>',
  robot: '<rect x="4" y="7" width="16" height="13" rx="4"/><path d="M12 3v4M1 12v4M23 12v4M9 16h6"/><circle cx="8.5" cy="12" r=".8"/><circle cx="15.5" cy="12" r=".8"/>',
  play: '<path d="m8 4 12 8-12 8V4Z"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5 8a8 8 0 0 1 13-3l2 2M19 16a8 8 0 0 1-13 3l-2-2"/>',
  folder: '<path d="M3 7V5a2 2 0 0 1 2-2h5l3 4h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pulse: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v5h16v-5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7v.2"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  trash: '<path d="M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
  key: '<circle cx="8" cy="8" r="5"/><path d="m12 12 9 9M16 16l3-3M19 19l3-3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>'
};
function icon(name) { return `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.package}</svg>`; }
function decorate(root = document) { root.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); }); }
function button(action, text, name, classes = '', auth = false) { return `<button class="button ${classes}" data-action="${action}" ${auth ? `data-auth="${auth === 'service' ? 'service' : 'platform'}"` : ''}>${name ? icon(name) : ''}${text}</button>`; }
const statusLabels = { New: '正在启动', Runnable: '机器人已就绪', Running: '正在执行任务', Closed: '机器人已停止', RobotError: '机器人连接异常', ClientError: '客户端异常', Upgrading: '正在更新组件', UpgradeFailed: '组件更新失败' };
const titles = { overview: '运行概览', components: '安装与更新', ca: 'CA驱动管理', tools: '运维工具', logs: '运行日志', settings: '设置' };
function time(value, full = false) { return value ? new Date(value).toLocaleString('zh-CN', full ? { hour12: false } : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '尚未同步'; }
function duration(value) { if (!value) return '—'; const seconds = Math.max(0, Math.floor((Date.now() - value) / 1000)); return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${seconds % 60}s`; }
function heading(title, description, actions = '') { return `<div class="page-heading"><div><h1>${title}</h1>${description ? `<p>${description}</p>` : ''}</div><div class="heading-actions">${actions}</div></div>`; }
function notice(scope = 'platform') { return `<div class="auth-notice" data-unauth="${scope}">${icon('shield')}<span>${scope === 'service' ? '在设置中登录客户端服务端，以检测版本、安装更新和发送心跳。' : '在设置中维护RPA云后台服务，并通过右上角选择运行账号。'}</span>${button(scope === 'service' ? 'service-login' : 'account', scope === 'service' ? '服务端登录' : '设置中的RPA云后台服务', '', 'link')}</div><div class="error-strip" id="page-error" role="status" hidden></div>`; }
function progress() { return '<div class="progress-panel" id="progress-panel" hidden><div class="progress-heading"><strong id="progress-label"></strong><span id="progress-value"></span></div><progress id="progress-bar" max="100"></progress><p>下载与安装期间，请保持 RPA Runtime 开启。</p></div>'; }

const views = {
  overview: () => `${heading('运行概览', '', button('open-work', '工作目录', 'folder'))}<div class="error-strip" id="page-error" role="status" hidden></div>${progress()}
    <section class="hero" id="robot-hero"><div class="hero-main"><div class="robot-mark">${icon('robot')}</div><div><div class="hero-eyebrow">ROBOT RUNTIME</div><h2><span id="hero-title">机器人已停止</span><span class="tag" id="hero-tag">未运行</span></h2><p class="hero-description" id="hero-description">准备就绪后，启动机器人开始自动化工作。</p></div></div><div class="hero-actions">${button('start', '启动', 'play', 'primary', true)}${button('stop', '停止', 'stop')}${button('restart', '重启', 'refresh', '', true)}</div></section>
    <div class="metrics"><article class="metric"><div class="metric-label">本次运行时长${icon('clock')}</div><div class="metric-value" id="uptime">—</div><div class="metric-note">自最近一次启动开始计时</div></article><article class="metric"><div class="metric-label">最近一次心跳${icon('pulse')}</div><div class="metric-value" id="heartbeat-value">—</div><div class="metric-note" id="heartbeat-note">等待与服务端建立连接</div></article><article class="metric"><div class="metric-label">机器人引擎版本${icon('package')}</div><div class="metric-value" id="engine-version">未安装</div><div class="metric-note"><span data-field="available-count">0</span> 个组件可更新 · ${button('go-components', '管理组件', '', 'link')}</div></article></div>
    <div class="columns"><section class="card"><div class="card-header"><h2>本机环境</h2><span class="tag" id="installed-tag">待安装</span></div><div class="card-body"><dl class="details"><div><dt>机器识别码</dt><dd class="mono" data-field="machine">未设置</dd></div><div><dt>工作目录</dt><dd class="mono" data-field="workpath"></dd></div><div><dt>服务端地址</dt><dd class="mono" data-field="server"></dd></div><div><dt>本机服务端口</dt><dd class="mono" data-field="port">9090</dd></div><div><dt>自动恢复</dt><dd id="recovery-info"></dd></div></dl><div class="quick-links">${button('go-settings', '连接设置', 'settings')}${button('open-logs', '日志目录', 'folder')}</div></div></section><section class="card"><div class="card-header"><h2>最近动态</h2>${button('go-logs', '查看全部', '', 'link')}</div><div class="card-body"><div class="activity" id="activity"></div></div></section></div><div class="bottom-tip">${icon('shield')}状态检测和心跳在后台持续运行，关闭窗口后可通过系统托盘重新打开。</div>`,
  components: () => `${heading('安装与更新', '统一管理机器人引擎、浏览器与运行依赖。', button('check-updates', '检查更新', 'refresh', '', 'service') + button('apply-updates', '更新可用组件', 'download', 'primary', 'service'))}${notice('service')}${progress()}<div class="client-pending" id="client-pending" hidden><span>RPA Runtime 新版本已下载，安装后将重新启动应用。</span>${button('install-client', '安装并重启运行端', 'download', 'primary', 'service')}</div><div class="install-banner"><span class="icon-tile">${icon('package')}</span><div><h2 id="install-heading">安装机器人运行环境</h2><p>从服务端同步安装清单，部署引擎与所需组件。</p></div>${button('install', '安装运行环境', 'download', 'primary', 'service')}</div><section class="card"><div class="card-header"><h2>运行组件 <span class="muted" id="component-total"></span></h2><span class="sub">上次检查：<span id="checked-time">尚未检查</span></span></div><div class="install-options"><label class="checkbox"><input id="overwrite" type="checkbox">安装时覆盖已有文件</label><label class="checkbox"><input id="install-autostart" type="checkbox" ${state.settings.launchAtLogin ? 'checked' : ''}>开机启动 RPA Runtime</label></div><table class="table"><thead><tr><th>组件名称</th><th>当前版本</th><th>可用版本</th><th>状态</th></tr></thead><tbody id="component-table"></tbody></table></section><div class="bottom-tip">${icon('info')}自动更新会等待机器人空闲。首次安装或修复环境前，请先停止机器人。</div>`,
  ca: () => caView(),
  tools: () => `${heading('运维工具', '处理运行环境、诊断日志和本机辅助程序。')}${notice()}<div class="tools-grid"><article class="tool-card"><span class="icon-tile">${icon('globe')}</span><h2>清理浏览器进程</h2><p>清理机器人工作目录下的浏览器与驱动进程。操作时暂停机器人，完成后恢复之前的运行状态。</p>${button('clearDriver', '清理浏览器', 'refresh', '', true)}</article><article class="tool-card"><span class="icon-tile">${icon('trash')}</span><h2>清理历史文件</h2><p>归档客户端日志、移除升级缓存，清理 60 天前的历史文件及 2 天前的 WebDriver 缓存。</p>${button('cleanup', '立即清理', 'trash')}</article><article class="tool-card"><span class="icon-tile">${icon('upload')}</span><h2>上传诊断文件</h2><p>打包工作目录内的单个日志文件并上传至服务端，供管理员定位运行问题。</p><form id="upload-form" class="upload-row"><input name="relativePath" placeholder="例如 logs/robot.log" aria-label="诊断文件相对路径" required><button class="button" type="submit" data-auth="service">上传</button></form></article><article class="tool-card"><span class="icon-tile">${icon('key')}</span><h2>启动 U 盾辅助程序</h2><p>打开本机 U 盾挂载工具。默认使用工作目录下的 usbclient/seebot.exe，可在设置中指定程序。</p>${button('mount-usb', '打开辅助程序', 'key', '', true)}</article><article class="tool-card danger-card"><span class="icon-tile">${icon('cpu')}</span><h2>重置本地数据库</h2><p>停止机器人并删除 db 目录中的数据文件，再恢复之前的运行状态。仅在确认需要重新初始化本机数据时使用。</p>${button('cleandb', '清理数据库文件', 'trash', 'danger', true)}</article><article class="tool-card"><span class="icon-tile">${icon('folder')}</span><h2>打开工作目录</h2><p>查看机器人的运行文件、浏览器环境、流程模板和日志。</p>${button('open-work', '打开文件夹', 'folder')}</article></div>`,
  logs: () => `${heading('运行日志', '查看客户端事件与操作结果，快速定位运行问题。', button('open-logs', '日志目录', 'folder') + button('export-logs', '导出日志', 'download'))}<section class="card"><div class="log-toolbar"><input id="log-search" type="search" placeholder="搜索日志内容…" aria-label="搜索日志"><select id="log-level" aria-label="日志等级"><option value="all">所有等级</option><option value="info">INFO</option><option value="warn">WARN</option><option value="error">ERROR</option></select>${button('pause-logs', '暂停滚动', 'stop')}</div><div class="log-console" id="log-console" role="log" aria-label="客户端运行日志"></div><div class="log-footer"><span>显示最近 <span id="log-count">0</span> 条事件 · 历史记录保存在 logs/runtime.log</span><span id="log-mode">实时更新</span></div></section><div class="info-chips"><span>INFO 常规运行事件</span><span>WARN 需要留意的状态</span><span>ERROR 执行失败与连接异常</span></div>`,
  settings: () => `${heading("设置", "配置客户端管理连接、RPA云后台服务及运行策略。")}${settingsTabs()}${settingsTab === "backends" ? backendSettings() : generalSettings()}`
};
function settingsTabs() {
  return '<div class="settings-tabs" role="tablist" aria-label="设置分类">' + [['general', '常规设置'], ['backends', 'RPA云后台服务']].map(([id, label]) => '<button type="button" role="tab" data-settings-tab="' + id + '" aria-selected="' + (settingsTab === id) + '">' + label + '</button>').join('') + '</div>';
}
function backendSettings() {
  return heading('RPA云后台服务', '维护业务服务地址和登录账号；通过右上角切换运行账号。', button('add-platform', '添加服务', 'globe', 'primary')).replace('<h1>', '<h2>').replace('</h1>', '</h2>') + '<section class="card platform-card" id="rpa-backends"><div class="card-header"><h2>服务账号 <span id="platform-total"></span></h2></div><div class="platform-table-wrap"><table class="table platform-table"><thead><tr><th>服务名称 / 地址</th><th>登录账号</th><th>登录状态</th><th>运行状态</th><th>操作</th></tr></thead><tbody id="platform-table"></tbody></table></div><div class="empty" id="platform-empty">尚未配置RPA云后台服务，请添加服务账号。</div><p class="form-description backend-note">切换账号后，服务地址与登录凭据将应用到本机执行器。编辑时密码留空将保留已保存的密码。</p></section>';
}
function openBackendSwitch() {
  const form = $('#backend-switch-form');
  form.elements.backendId.innerHTML = state.platforms.map(item => '<option value="' + escapeHtml(item.id) + '">' + escapeHtml(item.name + ' · ' + item.username) + '</option>').join('');
  form.elements.backendId.value = state.currentPlatform?.id || state.platforms[0]?.id || '';
  $('#backend-switch-error').textContent = '';
  updateBackendSwitch(); $('#backend-switch-dialog').showModal();
}
function updateBackendSwitch() {
  const form = $('#backend-switch-form');
  const item = state.platforms.find(row => row.id === form.elements.backendId.value);
  const locked = !!state.busy || ['New', 'Running', 'Upgrading'].includes(state.status);
  form.elements.backendId.disabled = locked || !state.platforms.length;
  $('#backend-switch-empty').hidden = !!state.platforms.length;
  $('#backend-switch-detail').textContent = item ? item.url + ' · ' + item.status : '';
  $('#backend-switch-submit').disabled = locked || !item;
}

function generalSettings() { return `<div class="error-strip" id="page-error" role="status" hidden></div><form id="settings-form"><div class="settings-layout"><div><section class="card form-card"><h2>连接与工作目录</h2><p class="form-description">首次启动会尝试读取旧客户端的机器码、服务器和工作目录。</p><div class="form-grid"><label class="full">服务端地址<input name="server" type="url" value="${escapeHtml(state.settings.server)}" required><small>填写完整 API 根地址，例如 https://example.com/api</small></label><label class="full">工作目录<div class="input-action"><input name="workPath" value="${escapeHtml(state.settings.workPath)}" required>${button('pick-directory', '选择目录', 'folder')}</div></label><label>机器识别码<input name="machineCode" value="${escapeHtml(state.settings.machineCode)}" placeholder="请输入服务端分配的机器码" maxlength="128" required></label><label>本机服务端口<input name="port" type="number" min="1024" max="65535" value="${state.settings.port}" required></label></div></section><section class="card form-card"><h2>运行策略</h2><p class="form-description">控制客户端登录、启动及自动维护行为。</p><label>Agent 接管端口<input name="agentControlPort" type="number" min="1024" max="65535" value="${state.settings.agentControlPort || 19090}" required></label><div class="switch-list">${switchField('agentControlEnabled', '允许 Agent 远程接管', '需配置至少16位 rpa.debug.access-token 或 RPA_DEBUG_ACCESS_TOKEN；接管成功后暂停自动任务')}${switchField('autoStart', '登录后自动启动机器人', '环境完整时自动启动，无需手动操作')}${switchField('autoUpdate', '自动检查并安装更新', '机器人空闲时更新运行组件与客户端')}${switchField('launchAtLogin', '开机启动 RPA Runtime', '安装版生效，登录 Windows 后在托盘运行')}${switchField('closeToTray', '关闭窗口时收起到托盘', '继续进行状态检测、心跳和更新')}${switchField('runAsAdmin', '以管理员身份启动机器人', '启动时由 Windows 请求管理员授权')}</div><div class="form-grid"><label>健康检查间隔（秒）<input name="healthSeconds" type="number" min="5" max="300" value="${state.settings.healthSeconds}" required></label><label>版本检查间隔（秒）<input name="updateSeconds" type="number" min="30" max="86400" value="${state.settings.updateSeconds}" required></label><label>连续失败多少次后重启<input name="failureThreshold" type="number" min="1" max="100" value="${state.settings.failureThreshold}" required></label><label>自动重启次数上限<input name="maxRestarts" type="number" min="0" max="100" value="${state.settings.maxRestarts}" required></label><label class="full">U 盾辅助程序（可选）<div class="input-action"><input name="usbExecutable" value="${escapeHtml(state.settings.usbExecutable)}" placeholder="默认：工作目录/usbclient/seebot.exe">${button('pick-executable', '选择程序', 'folder')}</div></label></div></section><div class="form-actions"><button class="button primary" type="submit" id="save-settings">保存设置</button></div></div><aside class="card note-card"><h3>配置说明</h3><p>更换服务器、工作目录、端口或机器码前，请先停止机器人。保存后需重新认证。</p><p>机器人共享配置写入工作目录的 <code>application.properties</code>。</p><p>RPA Runtime 设置保存在当前 Windows 用户的应用数据目录。</p><h3>关于 RPA Runtime</h3><p>RPA Runtime<br><span data-field="app-version"></span><br>Windows 桌面客户端</p></aside></div></form>`; }

function switchField(name, label, hint) { return `<div class="switch-row"><label for="setting-${name}">${label}<small>${hint}</small></label><input class="switch" type="checkbox" role="switch" id="setting-${name}" name="${name}" ${state.settings[name] ? 'checked' : ''} aria-label="${label}"></div>`; }

function navigate(next) {
  if (next !== 'settings') $('#platform-dialog').close();
  page = next;
  $('#content').innerHTML = views[page]();
  if (page === 'overview') {
    $('.heading-actions').insertAdjacentHTML('afterbegin', button('refresh-platforms', '刷新状态', 'refresh'));
    const context = document.createElement('div'); context.className = 'active-context'; context.id = 'active-context';
    context.innerHTML = `${icon('globe')}<span>RPA云后台服务：<strong data-field="current-platform">未选择</strong></span><span class="mono" data-field="current-username"></span>`;
    $('#robot-hero').before(context);
  }
  if (page === 'settings' && settingsTab === 'general') {
    const label = $('#settings-form [name="server"]').closest('label');
    label.firstChild.textContent = '客户端服务端地址';
    label.querySelector('small').textContent = '用于版本检测、升级与客户端心跳。执行器业务连接在设置中的RPA云后台服务中配置。';
    const session = document.createElement('div'); session.className = 'full service-session-row';
    session.innerHTML = `<div><strong>客户端服务端认证</strong><small data-field="service-session">未登录</small></div>${button('service-login', '登录服务端', 'shield')}${button('service-logout', '退出', '', 'link')}`;
    label.after(session);
    $('.note-card p').textContent = '服务端连接用于版本升级和心跳；执行器业务连接由设置中的RPA云后台服务维护。修改工作目录或执行器端口前，请先停止机器人。';
  }
  $('#breadcrumb').textContent = titles[page];
  document.querySelectorAll('[data-page]').forEach(node => { node.classList.toggle('active', node.dataset.page === page); node.setAttribute('aria-current', node.dataset.page === page ? 'page' : 'false'); });
  $('#content').scrollTop = 0;
  update();
}
function update() {
  const productionButton=document.querySelector('[data-action=production]');if(productionButton)productionButton.hidden=state.settings.executionMode!=='debug';
  const s = state.settings;
  const count = state.components.filter(item => item.available).length;
  const fields = { 'machine-short': s.machineCode || '尚未配置机器码', machine: s.machineCode || '未设置', workpath: s.workPath, server: s.server, port: String(s.port), endpoint: `127.0.0.1:${s.port}`, interval: `每 ${s.healthSeconds} 秒检查状态`, 'app-version': `v${state.version}`, account: state.currentPlatform ? `${state.currentPlatform.username || state.currentPlatform.name}${state.authenticated ? '' : ' · 待登录'}` : '选择服务账号', 'available-count': String(count), 'current-platform': state.currentPlatform?.name || '未选择', 'current-username': state.currentPlatform?.username || '', 'service-session': state.serviceAuthenticated ? `已登录：${state.serviceSession.username}` : '未登录客户端服务端' };
  document.querySelectorAll('[data-field]').forEach(node => { node.textContent = fields[node.dataset.field] ?? ''; node.title = node.textContent; });
  const connection = $('#connection');
  connection.className = `connection-pill ${state.connection}`;
  connection.querySelector('span').textContent = ({ online: '服务端已连接', offline: '服务端连接中断', unknown: '等待连接' })[state.connection];
  $('#update-count').textContent = count; $('#update-count').hidden = !count;
  document.querySelectorAll('[data-auth]').forEach(node => { node.disabled = !(node.dataset.auth === 'service' ? state.serviceAuthenticated : state.authenticated) || !!state.busy; });
  document.querySelectorAll('[data-unauth]').forEach(node => { node.hidden = node.dataset.unauth === 'service' ? state.serviceAuthenticated : state.authenticated; });
  document.querySelectorAll('[data-action="service-login"]').forEach(node => { node.disabled = !!state.busy; });
  document.querySelectorAll('[data-action="service-logout"]').forEach(node => { node.disabled = !!state.busy || !state.serviceSession.hasToken; });
  const pageError = $('#page-error'); if (pageError) { pageError.hidden = !state.lastError; pageError.textContent = state.lastError; }
  const operationalBusy = state.busy && state.busy !== '同步运行状态';
  $('#footer-state').textContent = state.busy ? `正在${state.busy}…` : (s.executionMode==='debug'?'Agent 调试模式 · ':'')+statusLabels[state.status];
  $('#footer-dot').className = `dot ${['Runnable', 'Running'].includes(state.status) ? 'green' : /Error|Failed/.test(state.status) ? 'red' : ''}`;
  for (const id of ['save-settings', 'login-submit', 'platform-save']) { const node = $(`#${id}`); if (node) node.disabled = !!operationalBusy; }
  for (const node of document.querySelectorAll('[data-action="add-platform"],[data-action="refresh-platforms"]')) node.disabled = !!state.busy;
  const locked = !!state.busy || ['New', 'Running', 'Upgrading'].includes(state.status);
  document.querySelectorAll('[data-action="start"]').forEach(node => { node.disabled = !state.authenticated || !state.installed || locked || state.status === 'Runnable'; });
  document.querySelectorAll('[data-action="stop"]').forEach(node => { node.disabled = !!state.busy || state.status === 'Closed'; });
  document.querySelectorAll('[data-action="restart"]').forEach(node => { node.disabled = !state.authenticated || !state.installed || locked; });
  updateBackendSwitch();
  const panel = $('#progress-panel');
  if (panel) {
    panel.hidden = !state.progress;
    if (state.progress) {
      const p = state.progress;
      $('#progress-label').textContent = `${({ install: '正在安装', download: '正在下载', verify: '正在校验本地缓存', cache: '正在使用本地缓存', extract: '正在解压本地安装包' })[p.stage] || '正在处理'} ${p.component}`;
      const percentage = p.total ? Math.min(100, Math.round((p.received || 0) / p.total * 100)) : null;
      $('#progress-value').textContent = percentage === null ? '准备中…' : `${percentage}%`;
      if (percentage === null) $('#progress-bar').removeAttribute('value'); else $('#progress-bar').value = percentage;
    }
  }
  if (page === 'overview') {
    const ready = state.status === 'Runnable'; const running = state.status === 'Running';
    $('#robot-hero').className = `hero ${ready ? 'ready' : running ? 'running' : /Error|Failed/.test(state.status) ? 'error' : ''}`;
    $('#hero-title').textContent = s.executionMode==='debug'?'Agent 调试模式':statusLabels[state.status];
    $('#hero-tag').className = `tag ${ready ? 'green' : running ? 'blue' : ''}`;
    $('#hero-tag').textContent = ready ? '健康' : running ? '执行中' : state.status === 'Closed' ? '未运行' : '检测中';
    $('#hero-description').textContent = !state.authenticated ? '先配置连接并登录，连接你的 RPA 工作空间。' : !state.installed ? '本机尚未完成部署，请先安装机器人运行环境。' : ({ Runnable: '机器人运行正常，正在等待自动化任务。', Running: '自动化任务正在执行，完成后可进行组件更新。', New: '正在等待本机机器人服务响应，请稍候。', Closed: '运行环境已就绪，可随时启动机器人。', RobotError: '无法连接机器人服务，正在按策略检查并尝试恢复。', UpgradeFailed: '更新未完成，请查看日志后重新更新。', Upgrading: '正在安装最新组件，完成后恢复机器人运行。' })[state.status] || '请查看运行日志了解详细状态。';


    $('#uptime').textContent = duration(state.startedAt);
    $('#heartbeat-value').textContent = state.lastHeartbeat ? time(state.lastHeartbeat) : '—';
    $('#heartbeat-note').textContent = state.lastHeartbeat ? `${s.healthSeconds} 秒同步一次 · ${state.connection === 'online' ? '连接正常' : '连接中断'}` : '等待与服务端建立连接';
    $('#engine-version').textContent = state.components.find(item => item.name === 'rpa-robot')?.version || '未安装';
    $('#installed-tag').textContent = state.installed ? '环境已部署' : '待安装'; $('#installed-tag').className = `tag ${state.installed ? 'green' : ''}`;
    $('#recovery-info').textContent = `已重启 ${state.restarts} / ${s.maxRestarts} 次 · 连续失败 ${state.failures} 次`;
    $('#activity').innerHTML = state.logs.slice(-6).reverse().map(item => `<div class="activity-row ${item.level}"><time>${escapeHtml(time(item.time))}</time><p>${escapeHtml(item.message)}</p></div>`).join('') || '<div class="empty">尚无运行事件</div>';
  }
  if (page === 'components') {
    $('#component-total').textContent = `(${state.components.length})`;
    $('#checked-time').textContent = time(state.checkedAt, true);
    $('#client-pending').hidden = !state.clientReady;
    $('#install-heading').textContent = state.installed ? '运行环境已部署' : '安装机器人运行环境';
    $('#component-table').innerHTML = state.components.map(item => `<tr><td><div class="component-name"><span>${icon(item.name === 'rpa-runtime' ? 'monitor' : item.name === 'rpa-robot' ? 'robot' : 'package')}</span><div>${escapeHtml(item.title)}<small>${escapeHtml(item.name)}</small></div></div></td><td class="mono">${escapeHtml(item.version)}</td><td class="mono" title="${escapeHtml(item.comment)}">${escapeHtml(item.available || '—')}</td><td>${item.available ? '<span class="tag blue">可更新</span>' : item.version === '未安装' ? '<span class="tag">未安装</span>' : '<span class="success-tick">● 已安装</span>'}</td></tr>`).join('');
    $('[data-action="apply-updates"]').disabled = !state.serviceAuthenticated || !!state.busy || ['New', 'Running', 'Upgrading'].includes(state.status);
  }
  if (page === 'ca') renderCa();
  if (page === 'logs') renderLogs();
  if (page === 'settings' && settingsTab === 'backends') renderPlatforms();
}
function renderPlatforms() {
  $('#platform-total').textContent = `(${state.platforms.length})`;
  $('#platform-empty').hidden = !!state.platforms.length;
  const locked = ['New', 'Running', 'Upgrading'].includes(state.status);
  $('#platform-table').innerHTML = state.platforms.map(item => {
    const selected = item.current;
    const switching = item.id === state.switchingPlatformId;
    const badge = item.status === '已登录' ? 'green' : item.status === '登录失败' ? 'red' : item.status === '待刷新' ? 'orange' : '';
    const action = (name, text, type = '', disabled = false) => `<button class="button ${type}" data-action="${name}" data-id="${escapeHtml(item.id)}" ${disabled || state.busy ? 'disabled' : ''}>${text}</button>`;
    return `<tr class="${selected ? 'platform-selected' : ''}" data-platform-id="${escapeHtml(item.id)}"><td><div class="platform-name"><strong>${escapeHtml(item.name)}</strong><span class="tag">${item.deploymentType === 'saas' ? 'SaaS' : '独立部署'}</span>${selected ? '<span class="tag blue">当前</span>' : ''}</div><div class="platform-url mono" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</div></td><td><span>${escapeHtml(item.username || '待补充')}</span>${item.customerName ? `<small class="platform-customer">${escapeHtml(item.customerName)}</small>` : ''}</td><td><span class="tag ${badge}">${escapeHtml(item.status)}</span>${item.error ? `<small class="platform-error" title="${escapeHtml(item.error)}">${escapeHtml(item.error)}</small>` : item.expiresAt ? `<small class="platform-customer">有效至 ${escapeHtml(time(item.expiresAt, true))}</small>` : ''}</td><td><span class="platform-run-state ${selected && state.status === 'Runnable' ? 'green' : ''}">${switching ? '切换中…' : selected ? escapeHtml(statusLabels[state.status]) : '未运行'}</span></td><td><div class="platform-actions">${action('edit-platform', '编辑')}${action('login-platform', '登录', '', selected && (state.authenticated || locked))}${action(selected && state.authenticated ? 'logout-platform' : 'remove-platform', selected && state.authenticated ? '退出' : '删除', 'link')}</div></td></tr>`;
  }).join('');
}
function updateDeploymentAddress() {
  const form = $('#platform-form');
  if (form.elements.deploymentType.value === 'saas') form.elements.url.value = 'https://rpa.seebon.com/api';
  else form.elements.url.value = '';
  form.elements.url.placeholder = form.elements.deploymentType.value === 'saas' ? 'https://rpa.seebon.com/api' : '请输入独立部署服务地址，例如 https://example.com/api';
}
function openPlatform(id) {
  const item = id ? state.platforms.find(record => record.id === id) : null;
  if (id && !item) throw new Error('平台账号已变化，请刷新列表');
  const form = $('#platform-form'); form.reset();
  form.elements.platformId.value = item?.id || ''; form.elements.name.value = item?.name || '';
  form.elements.deploymentType.value = item?.deploymentType || 'saas';
  updateDeploymentAddress();
  if (item) form.elements.url.value = item.url; form.elements.username.value = item?.username || '';
  form.elements.password.placeholder = item?.hasPassword ? '已保存，留空不修改' : '请输入登录密码';
  form.elements.password.required = !item?.hasPassword && !item;
  $('#platform-clear-label').hidden = !item?.hasPassword;
  $('#platform-dialog-title').textContent = item ? '编辑RPA云后台服务' : '添加RPA云后台服务';
  $('#platform-form-error').textContent = ''; $('#platform-dialog').showModal();
}
function renderLogs() {
  const query = ($('#log-search')?.value || '').toLowerCase(); const level = $('#log-level')?.value || 'all';
  const logs = (paused ? frozenLogs : state.logs).filter(item => (level === 'all' || level === item.level) && item.message.toLowerCase().includes(query));
  const output = $('#log-console'); if (!output) return;
  const atBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 50;
  output.innerHTML = logs.map(item => `<div class="log-line ${item.level}"><time>${escapeHtml(time(item.time))}</time><span class="level">${item.level.toUpperCase()}</span><span class="message">${escapeHtml(item.message)}</span></div>`).join('') || '<div class="empty">没有匹配的日志</div>';
  $('#log-count').textContent = logs.length;
  $('#log-mode').textContent = paused ? '已暂停' : '实时更新';
  if (!paused && atBottom) output.scrollTop = output.scrollHeight;
}
function toast(message, error = false) {
  const node = document.createElement('div'); node.className = `toast ${error ? 'error' : ''}`; node.textContent = message;
  $('#toasts').append(node); setTimeout(() => node.remove(), error ? 8000 : 4000);
}
function confirm(title, message) {
  $('#confirm-title').textContent = title; $('#confirm-message').textContent = message;
  $('#confirm-dialog').returnValue = ''; $('#confirm-dialog').showModal();
  return new Promise(resolve => { confirmResolve = resolve; });
}
$('#confirm-dialog').addEventListener('close', () => { confirmResolve?.($('#confirm-dialog').returnValue === 'confirm'); confirmResolve = null; });

document.addEventListener('click', async event => {
  const tab = event.target.closest('[data-settings-tab]'); if (tab) { settingsTab = tab.dataset.settingsTab; return navigate('settings'); }
  const navigation = event.target.closest('[data-page]'); if (navigation) return navigate(navigation.dataset.page);
  const target = event.target.closest('[data-action]'); if (!target || target.disabled) return;
  const action = target.dataset.action;
  try {
    if (action.startsWith('go-')) return navigate(action.slice(3));
    if (action === 'close-backend-switch') $('#backend-switch-dialog').close();
    else if (action === 'manage-backends') { $('#backend-switch-dialog').close(); settingsTab = 'backends'; navigate('settings'); }
    else if (action === 'account') {
      navigate('overview'); openBackendSwitch();
    } else if (action === 'add-platform') openPlatform();
    else if (action === 'edit-platform') openPlatform(target.dataset.id);
    else if (action === 'close-platform') { $('#platform-dialog').close(); $('#platform-form').reset(); }
    else if (action === 'login-platform') { await api.loginPlatform(target.dataset.id); toast('账号登录已完成'); }
    else if (action === 'remove-platform') {
      if (await confirm('删除平台账号', '将移除该平台保存的登录凭据。')) { await api.removePlatform(target.dataset.id); toast('平台账号已删除'); }
    } else if (action === 'logout-platform') {
      if (await confirm('退出当前账号', '将停止本机机器人并清除当前登录 Token，保存的账号仍可重新登录。')) { await api.logout(); toast('已退出当前账号'); }
    } else if (action === 'refresh-platforms') { await api.refreshPlatformStatus(); toast('运行状态已刷新'); }
    else if (action === 'service-login') {
      if (!state.settings.machineCode) { settingsTab = 'general'; navigate('settings'); toast('请先填写机器码并保存连接设置'); }
      else { $('#login-error').textContent = ''; $('#login-dialog').showModal(); }
    } else if (action === 'service-logout') {
      await api.logoutService(); toast('已退出客户端服务端登录');
    } else if (action === 'close-login') $('#login-dialog').close();
    else if (action === 'login-settings') { $('#login-dialog').close(); settingsTab = 'general'; navigate('settings'); }
    else if (['start', 'stop', 'restart', 'clearDriver', 'cleandb','production'].includes(action)) {
      if (action === 'cleandb' && !await confirm('清理本地数据库', '将删除工作目录 db 文件夹中的数据文件，此操作无法撤销。机器人会先停止，清理后恢复之前的运行状态。')) return;
      if (action === 'clearDriver' && !await confirm('清理浏览器进程', '机器人将暂停，浏览器及驱动进程会被关闭。完成后恢复之前的运行状态。')) return;
      await api.control(action); toast('操作已完成');
    } else if (action === 'install') {
      if (!await confirm('安装机器人运行环境', $('#overwrite').checked ? '将下载并覆盖运行文件，请确认机器人已停止。' : '将从服务端下载缺少的运行组件，请确认机器人已停止。')) return;
      await api.install({ overwrite: $('#overwrite').checked, launchAtLogin: $('#install-autostart').checked }); toast('运行环境安装完成');
    } else if (action === 'check-updates') { const updates = await api.checkUpdates(); toast(updates.length ? `发现 ${updates.length} 个组件可更新` : '未发现可用更新'); }
    else if (action === 'apply-updates') { await api.applyUpdates(); toast('组件更新操作已完成'); }
    else if (action === 'install-client') { if (await confirm('安装 RPA Runtime 更新', '将停止机器人并关闭 RPA Runtime，随后安装新版本。')) await api.installClient(); }
    else if (action === 'cleanup') { await api.maintenance(); toast('历史文件清理完成'); }
    else if (action === 'mount-usb') { await api.mountUsb(); toast('已启动 U 盾辅助程序'); }
    else if (action === 'open-work') await api.openFolder('work');
    else if (action === 'open-logs') await api.openFolder('logs');
    else if (action === 'export-logs') { const file = await api.exportLogs(); if (file) toast('日志已导出'); }
    else if (action === 'pick-directory') { const folder = await api.pickDirectory(); if (folder) $('#settings-form [name="workPath"]').value = folder; }
    else if (action === 'pick-executable') { const file = await api.pickExecutable(); if (file) $('#settings-form [name="usbExecutable"]').value = file; }
    else if (action === 'pause-logs') { paused = !paused; frozenLogs = [...state.logs]; target.innerHTML = icon(paused ? 'play' : 'stop') + (paused ? '继续更新' : '暂停滚动'); renderLogs(); }
  } catch (error) { toast(error.message, true); }
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!['login-form', 'settings-form', 'upload-form', 'platform-form', 'backend-switch-form'].includes(form.id)) return;
  event.preventDefault();
  try {
    if (form.id === 'login-form') {
      $('#login-error').textContent = ''; $('#login-submit').disabled = true;
      try { await api.login(Object.fromEntries(new FormData(form))); form.reset(); $('#login-dialog').close(); toast('客户端服务端登录成功'); }
      catch (error) { $('#login-error').textContent = error.message; form.elements.password.value = ''; }
      finally { $('#login-submit').disabled = false; }
    } else if (form.id === 'backend-switch-form') {
      $('#backend-switch-error').textContent = '';
      try { await api.switchPlatform(form.elements.backendId.value); $('#backend-switch-dialog').close(); toast('RPA云后台服务已切换'); }
      catch (error) { $('#backend-switch-error').textContent = error.message; }
    } else if (form.id === 'platform-form') {
      $('#platform-form-error').textContent = ''; $('#platform-save').disabled = true;
      try {
        const input = Object.fromEntries(new FormData(form)); input.clearPassword = form.elements.clearPassword.checked;
        if (input.platformId) input.id = input.platformId;
        delete input.platformId;
        const rows = state.platforms.map(({ id, name, url, username, deploymentType }) => ({ id, name, url, username, deploymentType }));
        const index = rows.findIndex(item => item.id === input.id);
        if (index >= 0) rows[index] = input; else rows.push(input);
        const result = await api.savePlatforms(rows);
        form.reset(); $('#platform-dialog').close(); toast(result.message);
      } catch (error) { $('#platform-form-error').textContent = error.message; }
      finally { $('#platform-save').disabled = false; }
    } else if (form.id === 'settings-form') {
      const data = Object.fromEntries(new FormData(form));
      for (const key of ['port', 'healthSeconds', 'updateSeconds', 'failureThreshold', 'maxRestarts','agentControlPort']) data[key] = Number(data[key]);
      for (const key of ['autoStart', 'autoUpdate', 'launchAtLogin', 'closeToTray', 'runAsAdmin','agentControlEnabled']) data[key] = form.elements[key].checked;
      await api.saveSettings(data); toast('设置已保存');
    } else if (form.id === 'upload-form') { await api.uploadFile(new FormData(form).get('relativePath')); toast('诊断文件已上传'); }
  } catch (error) { toast(error.message, true); }
});
document.addEventListener('input', event => { if (event.target.id === 'log-search') renderLogs(); });
document.addEventListener('change', event => { if (event.target.id === 'log-level') renderLogs(); if (event.target.name === 'backendId') updateBackendSwitch(); if (event.target.name === 'deploymentType') updateDeploymentAddress(); });
decorate();
api.onState(next => { state = next; update(); });
api.state().then(initial => { state = initial; navigate('overview'); }).catch(error => { $('#content').textContent = `无法加载运行环境：${error.message}`; });
setInterval(() => { if (state && page === 'overview' && $('#uptime')) $('#uptime').textContent = duration(state.startedAt); }, 1000);
