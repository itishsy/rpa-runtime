'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, safeStorage, net, clipboard } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { RuntimeApp } = require('../src/runtime-app');
const { safePath } = require('../src/files');
const { readLog, selectLogFile } = require('../src/log-view');
const { updateScript } = require('../src/self-update');
const { downloadAnonymous } = require('../src/ca-manager');
const { assertCaSafe, isPinnedCaHttpSource } = require('../src/ca-safety');

const uiTest = process.argv.includes('--ui-test');
app.setName('rpa-runtime');
app.setPath('userData', path.join(app.getPath('appData'), 'rpa-runtime'));
const userDataArg = process.argv.find(arg => arg.startsWith('--runtime-user-data='));
if (userDataArg) app.setPath('userData', path.resolve(userDataArg.slice('--runtime-user-data='.length)));
app.setAppUserModelId('com.seebon.rpa.runtime');
let window, tray, service, quitting = false, quitRequested = false;
const page = pathToFileURL(path.join(__dirname, '../renderer/index.html')).href;

function show() { if (window) { window.show(); if (window.isMinimized()) window.restore(); window.focus(); } }
function createWindow() {
  window = new BrowserWindow({ width: 1220, height: 820, minWidth: 980, minHeight: 700, show: false,
    backgroundColor: '#f5f7fb', title: 'RPA Runtime', icon: path.join(__dirname, '../assets/app.ico'),
    autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.loadFile(path.join(__dirname, '../renderer/index.html'));
  window.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) show(); });
  window.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    if (service?.config.settings.closeToTray && tray) window.hide();
    else requestQuit();
  });
}
function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, '../assets/app.ico'));
  tray = new Tray(icon.resize({ width: 20, height: 20 }));
  tray.setToolTip('RPA Runtime');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 RPA Runtime', click: show },
    { label: '启动机器人', click: () => service.control('start').catch(() => show()) },
    { label: '停止机器人', click: () => service.control('stop').catch(() => show()) },
    { type: 'separator' }, { label: '退出 RPA Runtime', click: requestQuit }
  ]));
  tray.on('double-click', show);
}
async function requestQuit() {
  if (quitRequested) return;
  if (service?.busy) { show(); await dialog.showMessageBox(window, { type: 'info', message: `正在${service.busy}，完成后再退出。` }); return; }
  quitRequested = true;
  try { await service?.shutdown(); quitting = true; app.quit(); }
  catch (error) { quitRequested = false; service?.startTimers(); show(); await dialog.showMessageBox(window, { type: 'error', message: `停止机器人失败：${error.message}` }); }
}
function registerIpc() {
  const routes = {
    state: () => service.snapshot(),
    readDebugToken: () => service.readDebugToken(),
    copyDebugToken: async () => {
      const token = await service.readDebugToken();
      if (!token) throw new Error('请先生成调试令牌');
      clipboard.writeText(token);
    },
    ...Object.fromEntries(['login', 'logout', 'logoutService', 'saveSettings', 'generateDebugCode', 'install', 'control', 'checkUpdates', 'applyUpdates', 'installClient', 'mountUsb', 'uploadFile', 'maintenance', 'savePlatforms', 'removePlatform', 'loginPlatform', 'switchPlatform', 'refreshPlatformStatus', 'refreshCa', 'queryUkeys', 'operateUkey', 'caOperate'].map(method => [method, (...args) => service[method](...args)])),
    openCaDownload: async (id, packageId) => {
      const record = service.ca.records.find(item => item.id === id);
      const driverPackage = record?.packages.find(item => item.id === packageId);
      if (driverPackage) assertCaSafe(driverPackage, 'install');
      const source = driverPackage?.url;
      if (!source) throw new Error('该驱动使用内置安装包');
      const url = new URL(source);
      if (url.protocol !== 'https:' && !isPinnedCaHttpSource(url, driverPackage.sha256)) throw new Error('下载地址必须是HTTPS');
      await shell.openExternal(url.href);
    },
    importCaCatalog: async () => {
      const result = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'CA驱动清单', extensions: ['json'] }] });
      if (result.canceled) return null;
      const file = result.filePaths[0]; if ((await fs.stat(file)).size > 1024 * 1024) throw new Error('驱动清单不能超过1MB');
      return service.saveCaCatalog(JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')));
    },
    exportCaCatalog: async () => {
      const result = await dialog.showSaveDialog(window, { defaultPath: 'ca-drivers.json', filters: [{ name: 'CA驱动清单', extensions: ['json'] }] });
      if (result.canceled) return null;
      await fs.writeFile(result.filePath, JSON.stringify(service.ca.records, null, 2)); return true;
    },
    pickDirectory: async () => { const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] }); return result.canceled ? null : result.filePaths[0]; },
    pickExecutable: async () => { const result = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'Windows 程序', extensions: ['exe'] }] }); return result.canceled ? null : result.filePaths[0]; },
    openFolder: async kind => {
      if (!['work', 'logs'].includes(kind)) throw new Error('不支持的目录');
      const directory = kind === 'work' ? service.config.settings.workPath : await safePath(service.config.settings.workPath, 'logs');
      await fs.mkdir(directory, { recursive: true });
      const error = await shell.openPath(directory); if (error) throw new Error(error);
    },
    readLogs: async source => {
      if (source === 'runtime') await service.logger.queue;
      return readLog(service.config.settings.workPath, source);
    },
    exportLogs: async (source = 'runtime', filename) => {
      if (source === 'runtime') await service.logger.queue;
      const selected = await selectLogFile(service.config.settings.workPath, source, filename);
      if (!selected) throw new Error('当前日志文件为空或已轮转，请刷新后重试');
      const result = await dialog.showSaveDialog(window, { defaultPath: selected.name, filters: [{ name: '日志文件', extensions: ['log'] }] });
      if (!result.canceled) { await fs.copyFile(selected.file, result.filePath); return result.filePath; }
      return null;
    },
    window: action => { if (action === 'hide') window.hide(); else if (action === 'quit') requestQuit(); else throw new Error('不支持的窗口操作'); }
  };
  for (const [name, handler] of Object.entries(routes)) ipcMain.handle(`runtime:${name}`, async (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== page) return { ok: false, error: '不允许的调用来源' };
    try { return { ok: true, data: await handler(...args) }; }
    catch (error) { return { ok: false, error: error.message }; }
  });
}

if (!uiTest && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show);
  app.on('before-quit', event => { if (!quitting) { event.preventDefault(); requestQuit(); } });
  app.whenReady().then(async () => {
    const desktop = {
      legacyNginx: app.isPackaged ? path.join(process.resourcesPath, 'nginx', 'nginx.exe') : path.join(__dirname, '..', 'vendor', 'nginx', 'nginx.exe'),
      frpc: app.isPackaged ? path.join(process.resourcesPath, 'frp', 'frpc.exe') : path.join(__dirname, '..', 'vendor', 'frp', 'frpc.exe'),
      downloadCa: (url, target, options) => downloadAnonymous(url, target, { ...options, fetchImpl: net.fetch.bind(net), fallbackFetchImpl: globalThis.fetch }),
      setLoginItem: async enabled => {
        if (uiTest) return;
        if (!app.isPackaged) { if (enabled) return; return; }
        app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args: ['--hidden'] });
      },
      createShortcut: async () => {
        if (uiTest || !app.isPackaged) return;
        const success = shell.writeShortcutLink(path.join(app.getPath('desktop'), 'RPA Runtime.lnk'), 'create', { target: process.execPath, cwd: path.dirname(process.execPath), description: 'RPA Runtime', icon: process.execPath, iconIndex: 0, appUserModelId: 'com.seebon.rpa.runtime' });
        if (!success) throw new Error('创建桌面快捷方式失败');
      },
      installClient: async installer => {
        if (uiTest || !app.isPackaged) throw new Error('请在打包安装后的 Windows 客户端中安装自身更新');
        const script = updateScript({ pid: process.pid, installer, executable: process.execPath, errorFile: path.join(app.getPath('userData'), 'update-error.log') });
        const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true });
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref(); quitting = true; await service.shutdown(); app.quit();
      }
    };
    service = await new RuntimeApp({ userData: app.getPath('userData'), version: app.getVersion(), desktop, safeStorage, caAdapter: uiTest ? { async inspect() { return { installed: false, residue: false }; }, async execute() { throw new Error('界面验证不会安装驱动'); }, async cleanup() { throw new Error('界面验证不会清理驱动'); } } : undefined, legacyRoot: uiTest ? path.join(app.getPath('userData'), 'legacy') : undefined }).init({ timers: !uiTest, autoConnect: !uiTest, });
    const updateError = path.join(app.getPath('userData'), 'update-error.log');
    try { service.report(new Error(`上次 RPA Runtime 更新未完成：${await fs.readFile(updateError, 'utf8')}`)); await fs.unlink(updateError); }
    catch (error) { if (error.code !== 'ENOENT') service.logger.warn(error.message); }
    service.on('state', state => { if (window && !window.isDestroyed()) window.webContents.send('runtime:state', state); });
    createWindow(); if (!uiTest) createTray(); registerIpc();
    if (!uiTest && app.isPackaged) await desktop.setLoginItem(service.config.settings.launchAtLogin);
  }).catch(async error => { await dialog.showErrorBox('RPA Runtime 启动失败', error.message); quitting = true; app.quit(); });
  app.on('activate', show);
  app.on('window-all-closed', () => { if (uiTest) { quitting = true; app.quit(); } });
}
