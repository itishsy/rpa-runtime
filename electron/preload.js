'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const methods = ['state', 'login', 'logout', 'logoutService', 'saveSettings', 'generateDebugCode', 'readDebugToken', 'copyDebugToken', 'install', 'control', 'checkUpdates', 'applyUpdates', 'installClient', 'mountUsb', 'uploadFile', 'maintenance', 'pickDirectory', 'pickExecutable', 'openFolder', 'readLogs', 'exportLogs', 'window', 'savePlatforms', 'removePlatform', 'loginPlatform', 'switchPlatform', 'refreshPlatformStatus', 'refreshCa', 'queryUkeys', 'operateUkey', 'caOperate', 'importCaCatalog', 'exportCaCatalog', 'openCaDownload'];
const api = {};
for (const method of methods) api[method] = async (...args) => {
  const result = await ipcRenderer.invoke(`runtime:${method}`, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.data;
};
api.onState = callback => {
  const listener = (_event, state) => callback(state);
  ipcRenderer.on('runtime:state', listener);
  return () => ipcRenderer.removeListener('runtime:state', listener);
};
contextBridge.exposeInMainWorld('runtime', Object.freeze(api));
