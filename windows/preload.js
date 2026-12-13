'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  state: () => ipcRenderer.invoke('library:state'),
  setQuery: (query) => ipcRenderer.invoke('library:query', query),
  setSort: (sort) => ipcRenderer.invoke('library:sort', sort),
  setLayout: (layout) => ipcRenderer.invoke('library:layout', layout),
  setAppearance: (value) => ipcRenderer.invoke('library:appearance', value),
  setCheckOnLaunch: (value) => ipcRenderer.invoke('library:checkOnLaunch', value),
  togglePin: (id) => ipcRenderer.invoke('library:pin', id),
  hide: (id) => ipcRenderer.invoke('library:hide', id),
  unhide: (id) => ipcRenderer.invoke('library:unhide', id),
  checkUpdates: () => ipcRenderer.invoke('library:check'),
  install: (id) => ipcRenderer.invoke('library:install', id),
  installAll: () => ipcRenderer.invoke('library:installAll'),
  open: (id) => ipcRenderer.invoke('library:open', id),
  uninstall: (id) => ipcRenderer.invoke('library:uninstall', id),
  reveal: (id) => ipcRenderer.invoke('library:reveal', id),
  checkLauncher: (interactive) => ipcRenderer.invoke('launcher:check', interactive),
  installLauncher: () => ipcRenderer.invoke('launcher:install'),
  checkCursor: () => ipcRenderer.invoke('cursor:check'),
  installCursor: () => ipcRenderer.invoke('cursor:install'),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  resourceUrl: (kind, name) => ipcRenderer.invoke('resource:url', kind, name),
  onChange: (cb) => {
    const listener = (_event, snapshot) => cb(snapshot);
    ipcRenderer.on('library:changed', listener);
    return () => ipcRenderer.removeListener('library:changed', listener);
  },
});
