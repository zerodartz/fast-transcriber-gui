'use strict';
// The only bridge between the window and the rest of the app.

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', {
  onState: (listener) => ipcRenderer.on('state', (_event, state) => listener(state)),
  ready: call('ready'),
  chooseFile: call('chooseFile'),
  dropFile: (file) => ipcRenderer.invoke('dropFile', webUtils.getPathForFile(file)),
  transcribe: call('transcribe'),
  cancel: call('cancel'),
  clear: call('clear'),
  copy: call('copy'),
  save: call('save'),
  setSpeakers: call('setSpeakers'),
  setSetting: call('setSetting'),
  getGlossary: call('getGlossary'),
  saveGlossary: call('saveGlossary'),
  getModelSource: call('getModelSource'),
  setModelSource: call('setModelSource'),
  showModels: call('showModels'),
  retryModels: call('retryModels'),
});
