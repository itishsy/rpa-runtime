'use strict';

const api = window.runtime;
const modeLabels = { production: '生产模式', debug: '调试模式', development: '开发模式' };
let state, page = 'overview', settingsTab = 'general', confirmResolve;
const logSources = { executor: '执行器日志', runtime: 'Runtime 日志' };
let logView = createLogView('executor');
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
const titles = { overview: '运行概览', components: '安装与更新', ca: 'CA驱动管理', ukey: 'UKey挂载', tools: '运维工具', logs: '运行日志', settings: '设置' };
function time(value, full = false) { return value ? new Date(value).toLocaleString('zh-CN', full ? { hour12: false } : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '尚未同步'; }
function duration(value) { if (!value) return '—'; const seconds = Math.max(0, Math.floor((Date.now() - value) / 1000)); return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${seconds % 60}s`; }
function heading(title, description, actions = '') { return `<div class="page-heading"><div><h1>${title}</h1>${description ? `<p>${description}</p>` : ''}</div><div class="heading-actions">${actions}</div></div>`; }
function notice(scope = 'platform') { return `<div class="auth-notice" data-unauth="${scope}">${icon('shield')}<span>${scope === 'service' ? '登录客户端服务端后可检测版本、安装更新和发送心跳。' : '在设置中维护RPA云后台服务，并通过右上角选择运行账号。'}</span>${button(scope === 'service' ? 'service-login' : 'account', scope === 'service' ? '服务端登录' : '设置中的RPA云后台服务', '', 'link')}</div><div class="error-strip" id="page-error" role="status" hidden></div>`; }
function progress() { return '<div class="progress-panel" id="progress-panel" hidden><div class="progress-heading"><strong id="progress-label"></strong><span id="progress-value"></span></div><progress id="progress-bar" max="100"></progress><p>下载与安装期间，请保持 RPA Runtime 开启。</p></div>'; }

const views = {
  ukey: () => ukeyView(),
  overview: () => `${heading('运行概览', '', button('open-work', '工作目录', 'folder'))}<div class="error-strip" id="page-error" role="status" hidden></div>${progress()}
    <section class="hero" id="robot-hero"><div class="hero-main"><div class="robot-mark">${icon('robot')}</div><div><div class="hero-eyebrow">ROBOT RUNTIME</div><h2><span id="hero-title">机器人已停止</span><span class="tag" id="hero-tag">未运行</span></h2><p class="hero-description" id="hero-description">准备就绪后，启动机器人开始自动化工作。</p></div></div><div class="hero-actions">${button('start', '启动', 'play', 'primary', true)}${button('stop', '停止', 'stop')}${button('restart', '重启', 'refresh', '', true)}</div></section>
    <div class="metrics"><article class="metric"><div class="metric-label">本次运行时长${icon('clock')}</div><div class="metric-value" id="uptime">—</div><div class="metric-note">自最近一次启动开始计时</div></article><article class="metric"><div class="metric-label">最近一次心跳${icon('pulse')}</div><div class="metric-value" id="heartbeat-value">—</div><div class="metric-note" id="heartbeat-note">等待与服务端建立连接</div></article><article class="metric"><div class="metric-label">机器人引擎版本${icon('package')}</div><div class="metric-value" id="engine-version">未安装</div><div class="metric-note"><span data-field="available-count">0</span> 个组件可更新 · ${button('go-components', '管理组件', '', 'link')}</div></article></div>
    <div class="columns"><section class="card"><div class="card-header"><h2>本机环境</h2><span class="tag" id="installed-tag">待安装</span></div><div class="card-body"><dl class="details"><div><dt>机器识别码</dt><dd class="mono" data-field="machine">未设置</dd></div><div><dt>工作目录</dt><dd class="mono" data-field="workpath"></dd></div><div><dt>服务端地址</dt><dd class="mono" data-field="server"></dd></div><div><dt>本机服务端口</dt><dd class="mono" data-field="port">9090</dd></div><div><dt>自动恢复</dt><dd id="recovery-info"></dd></div></dl><div class="quick-links">${button('go-settings', '连接设置', 'settings')}${button('open-logs', '日志目录', 'folder')}</div></div></section><section class="card"><div class="card-header"><h2>最近动态</h2>${button('go-logs', '查看全部', '', 'link')}</div><div class="card-body"><div class="activity" id="activity"></div></div></section></div><div class="bottom-tip">${icon('shield')}状态检测和心跳在后台持续运行，关闭窗口后可通过系统托盘重新打开。</div>`,
  components: () => `${heading('安装与更新', '统一管理机器人引擎、浏览器与运行依赖。', button('check-updates', '检查更新', 'refresh', '', 'service') + button('apply-updates', '更新可用组件', 'download', 'primary', 'service'))}${notice('service')}${clientServiceSettings()}${progress()}<div class="client-pending" id="client-pending" hidden><span>RPA Runtime 新版本已下载，安装后将重新启动应用。</span>${button('install-client', '安装并重启运行端', 'download', 'primary', 'service')}</div><div class="install-banner"><span class="icon-tile">${icon('package')}</span><div><h2 id="install-heading">安装机器人运行环境</h2><p>从服务端同步安装清单，部署引擎与所需组件。</p></div>${button('install', '安装运行环境', 'download', 'primary', 'service')}</div><section class="card"><div class="card-header"><h2>运行组件 <span class="muted" id="component-total"></span></h2><span class="sub">上次检查：<span id="checked-time">尚未检查</span></span></div><div class="install-options"><label class="checkbox"><input id="overwrite" type="checkbox">安装时覆盖已有文件</label><label class="checkbox"><input id="install-autostart" type="checkbox" ${state.settings.launchAtLogin ? 'checked' : ''}>开机启动 RPA Runtime</label></div><table class="table"><thead><tr><th>组件名称</th><th>当前版本</th><th>可用版本</th><th>状态</th></tr></thead><tbody id="component-table"></tbody></table></section><div class="bottom-tip">${icon('info')}自动更新会等待机器人空闲。首次安装或修复环境前，请先停止机器人。</div>`,
  ca: () => caView(),
  tools: () => `${heading('运维工具', '处理运行环境、诊断日志和本机辅助程序。')}${notice()}<div class="tools-grid"><article class="tool-card"><span class="icon-tile">${icon('globe')}</span><h2>清理浏览器进程</h2><p>清理机器人工作目录下的浏览器与驱动进程。操作时暂停机器人，完成后恢复之前的运行状态。</p>${button('clearDriver', '清理浏览器', 'refresh', '', true)}</article><article class="tool-card"><span class="icon-tile">${icon('trash')}</span><h2>清理历史文件</h2><p>归档客户端日志、移除升级缓存，清理 60 天前的历史文件及 2 天前的 WebDriver 缓存。</p>${button('cleanup', '立即清理', 'trash')}</article><article class="tool-card"><span class="icon-tile">${icon('upload')}</span><h2>上传诊断文件</h2><p>打包工作目录内的单个日志文件并上传至服务端，供管理员定位运行问题。</p><form id="upload-form" class="upload-row"><input name="relativePath" placeholder="例如 logs/robot.log" aria-label="诊断文件相对路径" required><button class="button" type="submit" data-auth="service">上传</button></form></article><article class="tool-card"><span class="icon-tile">${icon('key')}</span><h2>启动 U 盾辅助程序</h2><p>打开本机 U 盾挂载工具。默认使用工作目录下的 usbclient/seebot.exe，可在设置中指定程序。</p>${button('mount-usb', '打开辅助程序', 'key', '', true)}</article><article class="tool-card danger-card"><span class="icon-tile">${icon('cpu')}</span><h2>重置运行环境</h2><p>停止机器人并清空 db、cache、file、logs 目录中的所有文件和子目录。仅在确认需要重新初始化本机数据时使用。</p>${button('resetEnvironment', '重置运行环境', 'trash', 'danger', true)}</article><article class="tool-card"><span class="icon-tile">${icon('folder')}</span><h2>打开工作目录</h2><p>查看机器人的运行文件、浏览器环境、流程模板和日志。</p>${button('open-work', '打开文件夹', 'folder')}</article></div>`,
  logs: () => `${heading('运行日志', '', button('open-logs', '日志目录', 'folder') + button('export-logs', '导出日志', 'download'))}
    <section class="card logs-card">
      <div class="log-sources" role="group" aria-label="日志来源">
        ${Object.entries(logSources).map(([source, label]) => `<button type="button" data-action="log-source" data-source="${source}" aria-pressed="${logView.source === source}">${label}</button>`).join('')}
      </div>
      <div class="log-toolbar">
        <input id="log-search" type="search" placeholder="搜索当前日志…" aria-label="搜索当前日志">
        <select id="log-level" aria-label="日志等级"><option value="all">所有等级</option><option value="trace">TRACE</option><option value="debug">DEBUG</option><option value="info">INFO</option><option value="warn">WARN</option><option value="error">ERROR</option></select>
        ${button('pause-logs', '暂停更新', 'stop')}
      </div>
      <div class="log-console" id="log-console" role="log" aria-live="off" tabindex="0"></div>
      <div class="log-footer"><span id="log-summary"></span><span id="log-mode"></span></div>
    </section>`,
  settings: () => `${heading('设置', '管理客户端连接、后台账号、开发调试和运行策略。')}${settingsTabs()}
    <div id="settings-panel" role="tabpanel" aria-labelledby="settings-tab-${settingsTab}">${settingsSections[settingsTab].render()}</div>`
};
const settingsSections = {
  general: { label: '常规设置', render: generalSettings },
  backends: { label: '后台服务', render: backendSettings },
  debug: { label: '开发调试', render: debugSettings },
  policy: { label: '运行策略', render: policySettings }
};
function settingsTabs() {
  return `<div class="settings-tabs" role="tablist" aria-label="设置分类">
    ${Object.entries(settingsSections).map(([id, { label }]) => `<button type="button" role="tab" id="settings-tab-${id}" data-settings-tab="${id}" aria-controls="settings-panel" aria-selected="${settingsTab === id}">${label}</button>`).join('')}
  </div>`;
}
function backendSettings() {
  return heading('RPA云后台服务', '直连按原方式配置；启用代理时只需地址和连接密钥，右上角切换运行账号。', button('add-platform', '添加服务', 'globe', 'primary')).replace('<h1>', '<h2>').replace('</h1>', '</h2>') + '<section class="card platform-card" id="rpa-backends"><div class="card-header"><h2>服务账号 <span id="platform-total"></span></h2></div><div class="platform-table-wrap"><table class="table platform-table"><thead><tr><th>服务名称 / 地址</th><th>登录账号</th><th>登录状态</th><th>运行状态</th><th>操作</th></tr></thead><tbody id="platform-table"></tbody></table></div><div class="empty" id="platform-empty">尚未配置RPA云后台服务，请添加服务账号。</div><p class="form-description backend-note">切换账号后，服务地址与登录凭据将应用到本机执行器。代理模式自动读取服务名称和账号；地址不变时，密码或连接密钥留空可保留。</p></section>';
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

function settingsForm(content, note = '') {
  return `<div class="error-strip" id="page-error" role="status" hidden></div>
    <form id="settings-form"><div class="settings-layout${note ? '' : ' single-column'}"><div>
      ${content}
      <div class="form-actions"><button class="button primary" type="submit" id="save-settings">保存设置</button></div>
    </div>${note}</div></form>`;
}
function clientServiceSettings() {
  return `<details class="card form-card client-service-settings">
    <summary>客户端服务端设置</summary>
    <form id="settings-form">
      <label>客户端服务端地址<input name="server" type="url" value="${escapeHtml(state.settings.server)}" required></label>
      <div class="form-actions">
        <span class="muted" data-field="service-session"></span>
        ${button('service-logout', '退出服务端', '', 'link')}
        <button class="button primary" type="submit" id="save-settings">保存地址</button>
      </div>
    </form>
  </details>`;
}
function generalSettings() {
  return settingsForm(`<section class="card form-card"><h2>连接与工作目录</h2><p class="form-description">首次启动会尝试读取旧客户端的机器码、服务器和工作目录。</p><div class="form-grid"><div class="full service-session-row">
  <div><strong>当前后台服务</strong><small id="current-backend-summary"></small></div>
  ${button("add-current-backend", "添加云后台服务", "", "link")}
</div><label class="full">工作目录<div class="input-action"><input name="workPath" value="${escapeHtml(state.settings.workPath)}" required>${button('pick-directory', '选择目录', 'folder')}</div></label><label>机器识别码<input name="machineCode" value="${escapeHtml(state.settings.machineCode)}" placeholder="请输入服务端分配的机器码" maxlength="128" ${state.settings.executionMode === "production" ? "required" : ""}></label><label>本机服务端口<input name="port" type="number" min="1024" max="65535" value="${state.settings.port}" required></label></div></section>`, `<aside class="card note-card"><h3>配置说明</h3><p>云后台账号在「后台服务」中维护。修改工作目录或执行器端口前，请先停止机器人。</p><p>机器人共享配置写入工作目录的 <code>application.properties</code>。</p><p>RPA Runtime 设置保存在当前 Windows 用户的应用数据目录。</p><h3>关于 RPA Runtime</h3><p>RPA Runtime<br><span data-field="app-version"></span><br>Windows 桌面客户端</p></aside>`);
}
function debugSettings() {
  return settingsForm(`<section class="card form-card"><h2>开发调试</h2><p class="form-description">切换模式或数据库前请先停止机器人，保存后下次启动生效。</p><div class="form-grid"><label class="full">运行模式<select name="executionMode">${Object.entries(modeLabels).map(([mode, label]) => `<option value="${mode}" ${state.settings.executionMode === mode ? "selected" : ""}>${label}</option>`).join("")}</select></label></div><p id="production-mode-hint" class="form-description" ${state.settings.executionMode === "production" ? "" : "hidden"}>自动任务和自动同步已开启。请在常规设置中填写机器码。</p>
<div id="temporary-debug-code" ${state.settings.executionMode === "debug" ? "" : "hidden"}>
  <p class="form-description">调试令牌长期有效，可填入 IDE 的执行器连接设置。停止执行器后可重新生成，新令牌在下次启动时生效。</p>
  <label for="debug-code-value">当前调试令牌</label>
  <div class="input-action">
    <input id="debug-code-value" placeholder="尚未生成" readonly>
    ${button('copy-debug-token', '复制', '')}
    ${button('generate-debug-code', '重新生成', 'key')}
  </div>
  ${switchField('debugTunnelEnabled', '开启内网穿透', '保存后，调试执行器就绪时自动连接 FRP。')}
  <div class="form-grid" id="debug-tunnel-fields" ${state.settings.debugTunnelEnabled ? '' : 'hidden'}>
    <label>FRP 服务端 IP<input name="debugTunnelHost" value="${escapeHtml(state.settings.debugTunnelHost)}"></label>
    <label>FRP 服务端口<input type="number" name="debugTunnelServerPort" min="1" max="65535" value="${state.settings.debugTunnelServerPort}"></label>
    <div class="full">
      <label for="frp-client-path">FRP 客户端（可选）</label>
      <div class="input-action">
        <input id="frp-client-path" name="frpClientPath" readonly value="${escapeHtml(state.settings.frpClientPath || '')}" placeholder="默认使用内置客户端">
        <button type="button" class="button" data-action="pick-frp-client">选择文件</button>
        <button type="button" class="button" data-action="clear-frp-client">使用内置</button>
      </div>
      <p class="form-description">选择已获准使用的官方 FRP v0.55.1 Windows x64 客户端，保存后生效。</p>
    </div>
    <p class="form-description full" id="debug-tunnel-status" role="status"></p>
  </div>
</div>
<div id="debug-database-fields" ${state.settings.executionMode === "development" ? "" : "hidden"}>${switchField('debugMountUkey', '运行时挂载UKey', '开启后，开发调试流程允许CA激活、USB端口控制和点按器操作；需配套新版执行器，保存后重启机器人生效。')}<p class="form-description">开发调试使用下方后台MySQL数据库，保存后写入JAR同目录的 application.properties，并启用 developer.mysql.activated=on。</p><div class="form-grid"><label class="full">数据库连接<input name="debugDatabaseUrl" value="${escapeHtml(state.settings.debugDatabaseUrl || '')}" placeholder="jdbc:mysql://127.0.0.1:3306/rpa_robot?serverTimezone=Asia/Shanghai"><small>填写MySQL JDBC地址，包含数据库名称。</small></label><label>数据库账号<input name="debugDatabaseUsername" autocomplete="off" value="${escapeHtml(state.settings.debugDatabaseUsername || '')}"></label><label>数据库密码<input name="debugDatabasePassword" type="password" autocomplete="new-password" placeholder="${state.settings.debugDatabaseHasPassword ? '已保存，留空不修改' : '可为空'}"></label><label class="checkbox full"><input name="clearDebugDatabasePassword" type="checkbox">清除已保存的数据库密码</label></div></div></section>`);
}
function policySettings() {
  return settingsForm(`<section class="card form-card"><h2>运行策略</h2><p class="form-description">控制客户端登录、启动及自动维护行为。</p><label>Agent 接管端口<input name="agentControlPort" type="number" min="1024" max="65535" value="${state.settings.agentControlPort || 19090}" required></label><div class="switch-list">${switchField('agentControlEnabled', '允许 Agent 远程接管', '需配置至少16位 rpa.debug.access-token 或 RPA_DEBUG_ACCESS_TOKEN；接管成功后暂停自动任务')}${switchField('autoStart', '登录后自动启动机器人', '环境完整时自动启动，无需手动操作')}${switchField('autoUpdate', '自动检查并安装更新', '机器人空闲时更新运行组件与客户端')}${switchField('launchAtLogin', '开机启动 RPA Runtime', '安装版生效，登录 Windows 后在托盘运行')}${switchField('closeToTray', '关闭窗口时收起到托盘', '继续进行状态检测、心跳和更新')}${switchField('runAsAdmin', '以管理员身份启动机器人', '启动时由 Windows 请求管理员授权')}</div><div class="form-grid"><label>健康检查间隔（秒）<input name="healthSeconds" type="number" min="5" max="300" value="${state.settings.healthSeconds}" required></label><label>版本检查间隔（秒）<input name="updateSeconds" type="number" min="30" max="86400" value="${state.settings.updateSeconds}" required></label><label>连续失败多少次后重启<input name="failureThreshold" type="number" min="1" max="100" value="${state.settings.failureThreshold}" required></label><label>自动重启次数上限<input name="maxRestarts" type="number" min="0" max="100" value="${state.settings.maxRestarts}" required></label><label class="full">U 盾辅助程序（可选）<div class="input-action"><input name="usbExecutable" value="${escapeHtml(state.settings.usbExecutable)}" placeholder="默认：工作目录/usbclient/seebot.exe">${button('pick-executable', '选择程序', 'folder')}</div></label></div></section>`);
}

function switchField(name, label, hint) { return `<div class="switch-row"><label for="setting-${name}">${label}<small>${hint}</small></label><input class="switch" type="checkbox" role="switch" id="setting-${name}" name="${name}" ${state.settings[name] ? 'checked' : ''} aria-label="${label}"></div>`; }

function navigate(next) {
  if (next !== 'settings') $('#platform-dialog').close();
  page = next;
  if (page === 'logs') logView = createLogView(logView.source);
  $('#content').innerHTML = views[page]();
  if (page === 'overview') {
    $('.heading-actions').insertAdjacentHTML('afterbegin', button('refresh-platforms', '刷新状态', 'refresh'));
    const identity = $('.page-heading > div');
    identity.classList.add('overview-title-row');
    identity.insertAdjacentHTML('beforeend', '<span id="overview-username" class="overview-username" hidden></span>');
  }
  $('#breadcrumb').textContent = titles[page];
  document.querySelectorAll('[data-page]').forEach(node => { node.classList.toggle('active', node.dataset.page === page); node.setAttribute('aria-current', node.dataset.page === page ? 'page' : 'false'); });
  $('#content').scrollTop = 0;
  update();
  void refreshDebugToken().catch(error => toast(error.message, true));
  if (page === 'logs') { renderLogs(); void refreshLogs(); }
  if (page === 'ukey') void loadUkeys();
}
async function refreshDebugToken() {
  const input = $('#debug-code-value');
  if (!input) return;
  const token = await api.readDebugToken();
  if (input.isConnected) {
    input.value = token;
    $('[data-action="copy-debug-token"]').disabled = !token;
  }
}
function update() {
  if (page === 'ukey') renderUkeys();
  const productionButton=document.querySelector('[data-action=production]');if(productionButton)productionButton.hidden=state.settings.executionMode==='production';
  const s = state.settings;
  const tunnelStatus = $('#debug-tunnel-status');
  if (tunnelStatus) {
    tunnelStatus.textContent = {
      off: s.debugTunnelEnabled && s.executionMode === 'debug'
        ? '等待调试执行器启动'
        : '保存设置后开启',
      connecting: '正在连接 FRP…',
      ready: `IDE 远程执行器地址 ${state.debugTunnelAddress}，请使用上方调试令牌。`,
      'client-error': 'FRP 客户端缺失或校验失败，请重新选择客户端并保存设置。',
      error: 'FRP 连接失败，请检查服务端地址、认证和 19091 端口是否可用。'
    }[state.debugTunnelStatus] || '';
  }
  const databasePassword = document.querySelector('#settings-form [name="debugDatabasePassword"]');
  if (databasePassword) databasePassword.placeholder = s.debugDatabaseHasPassword ? '已保存，留空不修改' : '可为空';
  const count = state.components.filter(item => item.available).length;
  const fields = { 'machine-short': s.machineCode || '尚未配置机器码', machine: s.machineCode || '未设置', workpath: s.workPath, server: s.server, port: String(s.port), endpoint: `127.0.0.1:${s.port}`, interval: `每 ${s.healthSeconds} 秒检查状态`, 'app-version': `v${state.version}`, account: state.currentPlatform ? `${state.currentPlatform.username || state.currentPlatform.name}${state.authenticated ? '' : ' · 待登录'}` : '选择服务账号', 'available-count': String(count), 'current-platform': state.currentPlatform?.name || '未选择', 'current-username': state.currentPlatform?.username || '', 'service-session': state.serviceAuthenticated ? `已登录：${state.serviceSession.username}` : '未登录客户端服务端' };
  document.querySelectorAll('[data-field]').forEach(node => { node.textContent = fields[node.dataset.field] ?? ''; node.title = node.textContent; });
  const backendSummary = $('#current-backend-summary');
  if (backendSummary) {
    const current = state.currentPlatform;
    backendSummary.textContent = current
      ? [current.name, current.username, current.url, state.authenticated ? '已登录' : '未登录'].filter(Boolean).join(' · ')
      : '尚未选择云后台服务';
    const addBackend = $('[data-action="add-current-backend"]');
    addBackend.hidden = !!current && state.authenticated;
    addBackend.disabled = !!state.busy;
  }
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
  $('[data-field="execution-mode"]').textContent = modeLabels[s.executionMode];
  $('[data-field="machine-short"]').hidden = s.executionMode !== 'production';
  $('#footer-state').textContent = state.busy ? `正在${state.busy}…` : statusLabels[state.status];
  const generateCode = $('[data-action="generate-debug-code"]');
  if (generateCode) generateCode.disabled = s.executionMode !== 'debug' || !!state.busy || state.status !== 'Closed';
  const copyToken = $('[data-action="copy-debug-token"]');
  if (copyToken) copyToken.disabled = s.executionMode !== 'debug' || !$('#debug-code-value').value;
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
      $('#progress-label').textContent = `${({ install: '正在安装', download: '正在下载', retry: '正在重试下载', verify: '正在校验本地缓存', cache: '正在使用本地缓存', extract: '正在解压本地安装包' })[p.stage] || '正在处理'} ${p.component}`;
      const percentage = p.total ? Math.min(100, Math.round((p.received || 0) / p.total * 100)) : null;
      $('#progress-value').textContent = percentage === null ? '准备中…' : `${percentage}%`;
      if (percentage === null) $('#progress-bar').removeAttribute('value'); else $('#progress-bar').value = percentage;
    }
  }
  if (page === 'overview') {
    const title = $('.page-heading h1');
    title.textContent = state.currentPlatform?.name || titles.overview;
    title.classList.toggle('selected-backend-title', !!state.currentPlatform);
    const username = $('#overview-username');
    username.textContent = state.currentPlatform?.username || '';
    username.title = username.textContent;
    username.hidden = !username.textContent;
    const ready = state.status === 'Runnable'; const running = state.status === 'Running';
    $('#robot-hero').className = `hero ${ready ? 'ready' : running ? 'running' : /Error|Failed/.test(state.status) ? 'error' : ''}`;
    $('#hero-title').textContent = statusLabels[state.status];
    $('#hero-tag').className = `tag ${ready ? 'green' : running ? 'blue' : ''}`;
    $('#hero-tag').textContent = ready ? '健康' : running ? '执行中' : state.status === 'Closed' ? '未运行' : '检测中';
    const mode = s.executionMode === 'production' ? '' : modeLabels[s.executionMode];
    const description = !state.authenticated ? '先配置连接并登录，连接你的 RPA 工作空间。' : !state.installed ? '本机尚未完成部署，请先安装机器人运行环境。' : ({ Runnable: mode ? '正在等待自动化任务。' : '机器人运行正常，正在等待自动化任务。', Running: '自动化任务正在执行，完成后可进行组件更新。', New: '正在等待本机机器人服务响应，请稍候。', Closed: '运行环境已就绪，可随时启动机器人。', RobotError: '无法连接机器人服务，正在按策略检查并尝试恢复。', UpgradeFailed: '更新未完成，请查看日志后重新更新。', Upgrading: '正在安装最新组件，完成后恢复机器人运行。' })[state.status] || '请查看运行日志了解详细状态。';
    $('#hero-description').textContent = (mode ? mode + '，' : '') + description;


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
    return `<tr class="${selected ? 'platform-selected' : ''}" data-platform-id="${escapeHtml(item.id)}"><td><div class="platform-name"><strong>${escapeHtml(item.name)}</strong><span class="tag">${item.connectionMode === 'proxy' ? '代理服务' : item.deploymentType === 'saas' ? 'SaaS' : '独立部署'}</span>${selected ? '<span class="tag blue">当前</span>' : ''}</div><div class="platform-url mono" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</div></td><td><span>${escapeHtml(item.username || '待补充')}</span>${item.customerName ? `<small class="platform-customer">${escapeHtml(item.customerName)}</small>` : ''}</td><td><span class="tag ${badge}">${escapeHtml(item.status)}</span>${item.error ? `<small class="platform-error" title="${escapeHtml(item.error)}">${escapeHtml(item.error)}</small>` : item.expiresAt ? `<small class="platform-customer">有效至 ${escapeHtml(time(item.expiresAt, true))}</small>` : ''}</td><td><span class="platform-run-state ${selected && state.status === 'Runnable' ? 'green' : ''}">${switching ? '切换中…' : selected ? escapeHtml(statusLabels[state.status]) : '未运行'}</span></td><td><div class="platform-actions">${action('edit-platform', '编辑')}${action('login-platform', item.connectionMode==='proxy'?'连接':'登录', '', selected && (state.authenticated || locked))}${action(selected && state.authenticated ? 'logout-platform' : 'remove-platform', selected && state.authenticated ? '退出' : '删除', 'link')}</div></td></tr>`;
  }).join('');
}
function updateDeploymentAddress() {
  const form=$('#platform-form');form.elements.url.value=form.elements.deploymentType.value==='saas'?'https://rpa.seebon.com/api':'';
  form.elements.url.placeholder=form.elements.deploymentType.value==='saas'?'https://rpa.seebon.com/api':'请输入独立部署服务地址，例如 https://example.com/api';
}
function openPlatform(id) {
  const item=id?state.platforms.find(p=>p.id===id):null;if(id&&!item)throw Error('平台账号已变化，请刷新列表');
  const form=$('#platform-form');form.reset();form.elements.platformId.value=item?.id||'';form.elements.enableProxy.checked=item?.connectionMode==='proxy';
  form.elements.name.value=item?.name||'';form.elements.deploymentType.value=item?.connectionMode==='proxy'?'saas':item?.deploymentType||'saas';updateDeploymentAddress();
  if(item&&item.connectionMode!=='proxy')form.elements.url.value=item.url;
  form.elements.proxyUrl.value=item?.connectionMode==='proxy'?item.url:'';form.elements.username.value=item?.username||'';
  form.elements.password.placeholder=item?.hasPassword?'已保存，留空不修改':'请输入登录密码';
  updatePlatformConnection();$('#platform-dialog-title').textContent=item?'编辑RPA云后台服务':'添加RPA云后台服务';$('#platform-form-error').textContent='';$('#platform-dialog').showModal();
}
function updatePlatformConnection(){
  const form=$('#platform-form'),proxy=form.elements.enableProxy.checked,item=state.platforms.find(p=>p.id===form.elements.platformId.value);
  $('#platform-direct-fields').hidden=proxy;$('#platform-proxy-fields').hidden=!proxy;
  for(const name of ['name','url','username'])form.elements[name].required=!proxy;
  form.elements.password.required=!proxy&&(!item||item.connectionMode==='proxy');form.elements.proxyUrl.required=proxy;
  const sameAddress=item?.connectionMode==='proxy'&&form.elements.proxyUrl.value.trim().replace(/\/+$/,'')===item.url;
  const keepKey=sameAddress&&item?.hasProxyKey;form.elements.proxyKey.required=proxy&&!keepKey;form.elements.proxyKey.placeholder=keepKey?'已保存，留空不修改':'从Cloud Proxy复制Runtime连接密钥';
  $('#platform-clear-label').hidden=proxy||!item?.hasPassword;
  $('#platform-connection-hint').textContent=proxy?'只需设置代理地址和连接密钥，服务名称及账号自动读取。':'保存后自动登录，账号凭据由 Windows 加密保存。';
  $('#platform-save').textContent=proxy?'连接并保存':'保存并登录';
}
function createLogView(source) {
  return { source, snapshot: null, paused: false, pending: false, error: '', markup: '' };
}
async function refreshLogs() {
  const view = logView;
  if (page !== 'logs' || view.paused || view.pending) return;
  view.pending = true;
  try {
    const snapshot = await api.readLogs(view.source);
    if (!view.paused) { view.snapshot = snapshot; view.error = ''; }
  } catch (error) {
    if (!view.paused) view.error = error.message;
  } finally {
    view.pending = false;
    if (page === 'logs' && logView === view) renderLogs();
  }
}
function renderLogs() {
  const output = $('#log-console');
  if (!output) return;
  const { source, snapshot, error, paused } = logView;
  const query = $('#log-search').value.trim().toLowerCase();
  const level = $('#log-level').value;
  const entries = snapshot?.entries || [];
  const visible = entries.filter(item => (level === 'all' || level === item.level) && `${item.time} ${item.level} ${item.message}`.toLowerCase().includes(query));
  const empty = error ? `读取日志失败：${error}` : !snapshot ? '正在读取日志…' : !entries.length ? '暂无日志' : '没有匹配的日志';
  const markup = visible.map(item => {
    const date = item.time ? source === 'runtime' ? time(item.time, true) : item.time : '';
    return `<div class="log-line ${escapeHtml(item.level)}"><time title="${escapeHtml(date)}">${escapeHtml(date)}</time><span class="level">${escapeHtml(item.level.toUpperCase())}</span><span class="message">${escapeHtml(item.message)}</span></div>`;
  }).join('') || `<div class="empty">${escapeHtml(empty)}</div>`;
  if (markup !== logView.markup) {
    const atBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 50;
    output.innerHTML = markup;
    logView.markup = markup;
    if (!paused && atBottom) output.scrollTop = output.scrollHeight;
  }
  output.setAttribute('aria-label', logSources[source]);
  $('[data-action="export-logs"]').disabled = !snapshot?.filename || !!error;
  $('#log-summary').textContent = snapshot?.filename ? `logs/${snapshot.filename} · 显示 ${visible.length} / ${entries.length} 条` : '';
  $('#log-mode').textContent = paused ? '已暂停' : error ? '读取失败' : '实时更新';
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
    if (action === 'go-logs') logView = createLogView('runtime');
    if (action.startsWith('go-')) return navigate(action.slice(3));
    if (action === 'close-backend-switch') $('#backend-switch-dialog').close();
    else if (action === 'manage-backends') { $('#backend-switch-dialog').close(); settingsTab = 'backends'; navigate('settings'); }
    else if (action === 'account') {
      navigate('overview'); openBackendSwitch();
    } else if (action === 'add-platform') openPlatform();
    else if (action === 'add-current-backend') {
      settingsTab = 'backends';
      navigate('settings');
      openPlatform();
    }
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
    else if (['start', 'stop', 'restart', 'clearDriver', 'resetEnvironment', 'production'].includes(action)) {
      if (action === 'resetEnvironment' && !await confirm('重置运行环境', '机器人将停止。db、cache、file、logs 下的所有文件和子目录将被删除，且无法恢复。仅在确认需要重新初始化本机数据时继续。')) return;
      if (action === 'clearDriver' && !await confirm('清理浏览器进程', '机器人将暂停，浏览器及驱动进程会被关闭。完成后恢复之前的运行状态。')) return;
      await api.control(action); toast(action === 'resetEnvironment' ? '运行环境已重置，机器人已停止' : '操作已完成');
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
    else if (action === 'export-logs') { const file = await api.exportLogs(logView.source, logView.snapshot?.filename); if (file) toast('日志已导出'); }
    else if (action === 'log-source' && target.dataset.source !== logView.source) {
      logView = createLogView(target.dataset.source);
      document.querySelectorAll('[data-action="log-source"]').forEach(node => node.setAttribute('aria-pressed', node === target));
      $('[data-action="pause-logs"]').innerHTML = icon('stop') + '暂停更新';
      renderLogs(); void refreshLogs();
    }
    else if (action === 'generate-debug-code') {
      await api.generateDebugCode();
      await refreshDebugToken();
      toast('调试令牌已重新生成');
    }
    else if (action === 'copy-debug-token') {
      await api.copyDebugToken();
      toast('调试令牌已复制');
    }
    else if (action === 'pick-directory') { const folder = await api.pickDirectory(); if (folder) $('#settings-form [name="workPath"]').value = folder; }
    else if (action === 'pick-executable') { const file = await api.pickExecutable(); if (file) $('#settings-form [name="usbExecutable"]').value = file; }
    else if (action === 'pick-frp-client') {
      const file = await api.pickExecutable();
      if (file) $('#frp-client-path').value = file;
    }
    else if (action === 'clear-frp-client') $('#frp-client-path').value = '';
    else if (action === 'pause-logs') {
      logView.paused = !logView.paused;
      target.innerHTML = icon(logView.paused ? 'play' : 'stop') + (logView.paused ? '继续更新' : '暂停更新');
      renderLogs(); void refreshLogs();
    }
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
        const proxy=form.elements.enableProxy.checked;input.connectionMode=proxy?'proxy':'direct';
        if(proxy){input.url=input.proxyUrl;input.name='';input.proxyAutoName=true;input.username=state.platforms.find(p=>p.id===input.id)?.username||'';delete input.password;input.clearPassword=false;}
        else {delete input.proxyKey;input.proxyAutoName=false;}
        delete input.enableProxy;delete input.proxyUrl;
        const rows = state.platforms.map(({ id, name, url, username, deploymentType,connectionMode }) => ({ id, name, url, username, deploymentType,connectionMode }));
        const index = rows.findIndex(item => item.id === input.id);
        if (index >= 0) rows[index] = input; else rows.push(input);
        const result = await api.savePlatforms(rows);
        form.reset(); $('#platform-dialog').close(); toast(result.message);
      } catch (error) { $('#platform-form-error').textContent = error.message; }
      finally { $('#platform-save').disabled = false; }
    } else if (form.id === 'settings-form') {
      const data = Object.fromEntries(new FormData(form));
      for (const key of ['port', 'healthSeconds', 'updateSeconds', 'failureThreshold', 'maxRestarts', 'agentControlPort', 'debugTunnelServerPort']) {
        if (Object.hasOwn(data, key)) data[key] = Number(data[key]);
      }
      for (const key of ['autoStart', 'autoUpdate', 'launchAtLogin', 'closeToTray', 'runAsAdmin', 'agentControlEnabled', 'debugMountUkey', 'clearDebugDatabasePassword', 'debugTunnelEnabled']) {
        const checkbox = form.elements.namedItem(key);
        if (checkbox) data[key] = checkbox.checked;
      }
      if (data.executionMode && data.executionMode !== 'development') {
        for (const key of ['debugDatabaseUrl', 'debugDatabaseUsername', 'debugDatabasePassword', 'debugMountUkey', 'clearDebugDatabasePassword']) delete data[key];
      }
      if (data.executionMode !== 'debug' || !data.debugTunnelEnabled) {
        for (const key of ['debugTunnelHost', 'debugTunnelServerPort']) delete data[key];
        if (data.executionMode !== 'debug') delete data.debugTunnelEnabled;
      }
      await api.saveSettings(data);
      if (data.executionMode) await refreshDebugToken();
      if (form.elements.debugDatabasePassword) {
        form.elements.debugDatabasePassword.value = '';
        form.elements.clearDebugDatabasePassword.checked = false;
      }
      toast('设置已保存');
    } else if (form.id === 'upload-form') { await api.uploadFile(new FormData(form).get('relativePath')); toast('诊断文件已上传'); }
  } catch (error) { toast(error.message, true); }
});
document.addEventListener('input', event => { if (event.target.id === 'log-search') renderLogs(); });
document.addEventListener('change', event => { if (event.target.id === 'log-level') renderLogs(); if (event.target.name === 'backendId') updateBackendSwitch(); if (event.target.name === 'deploymentType') updateDeploymentAddress(); if(event.target.name==='enableProxy')updatePlatformConnection(); });
document.addEventListener('change', event => {
  if (event.target.name === 'debugTunnelEnabled') $('#debug-tunnel-fields').hidden = !event.target.checked;
});
decorate();
api.onState(next => { state = next; update(); });
setInterval(() => { if (!document.hidden) void refreshLogs(); }, 2000);
api.state().then(initial => { state = initial; navigate('overview'); }).catch(error => { $('#content').textContent = `无法加载运行环境：${error.message}`; });
setInterval(() => { if (state && page === 'overview' && $('#uptime')) $('#uptime').textContent = duration(state.startedAt); }, 1000);

document.addEventListener('change', event => { if (event.target.matches('#settings-form [name="executionMode"]')) { $('#debug-database-fields').hidden = event.target.value !== 'development'; $('#temporary-debug-code').hidden = event.target.value !== 'debug'; $('#production-mode-hint').hidden = event.target.value !== 'production'; } });

$('#platform-form [name="proxyUrl"]').addEventListener('input',updatePlatformConnection);
