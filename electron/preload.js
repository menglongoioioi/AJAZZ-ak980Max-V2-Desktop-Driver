/**
 * preload.js — 受控桥接
 * 渲染进程只能通过这里暴露的少量接口访问原生能力。
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  getAppInfo: () => ipcRenderer.invoke('app:info'),

  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    onState: (cb) => ipcRenderer.on('window:state', (_e, s) => cb(s))
  },

  config: {
    readBundled: () => ipcRenderer.invoke('config:read'),
    save: (defaultName, content) => ipcRenderer.invoke('config:save', { defaultName, content }),
    load: () => ipcRenderer.invoke('config:load')
  }
});
