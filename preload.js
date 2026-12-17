const { contextBridge, ipcRenderer } = require('electron');

// 订阅事件，返回取消订阅函数
const on = (ch) => (cb) => {
  const h = (_e, d) => cb(d);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('api', {
  state: () => ipcRenderer.invoke('state'),
  add: (name) => ipcRenderer.invoke('add', name),
  rename: (id, name, color) => ipcRenderer.invoke('rename', id, name, color),
  switchTo: (id, opts) => ipcRenderer.invoke('switch', id, opts),
  queueSwitch: (id) => ipcRenderer.invoke('queueSwitch', id),
  cancelQueue: () => ipcRenderer.invoke('cancelQueue'),
  remove: (id) => ipcRenderer.invoke('remove', id),
  search: (q) => ipcRenderer.invoke('search', q),
  relayText: (threadId) => ipcRenderer.invoke('relayText', threadId),
  copyText: (text) => ipcRenderer.invoke('copyText', text),
  stats: () => ipcRenderer.invoke('stats'),
  setSetting: (key, value) => ipcRenderer.invoke('setSetting', key, value),
  focusBlocker: (pid) => ipcRenderer.invoke('focusBlocker', pid),
  shortcutRecording: (on) => ipcRenderer.invoke('shortcutRecording', !!on),
  doctor: () => ipcRenderer.invoke('doctor'),
  onProgress: on('progress'),
  onExternal: on('external'),
  onAskSwitch: on('ask-switch'),
});
