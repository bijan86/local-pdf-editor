const { contextBridge, ipcRenderer, webUtils } = require('electron')
const call = name => (...args) => ipcRenderer.invoke(name, ...args)

contextBridge.exposeInMainWorld('api', {
  pick: call('pick'), save: call('save'), saveAs: call('saveAs'), saveMany: call('saveMany'),
  state: call('state'), ready: call('ready'), close: call('close'),
  dropped: file => ipcRenderer.invoke('dropped', webUtils.getPathForFile(file)),
  onCommand: fn => ipcRenderer.on('command', (_e, id) => fn(id)),
  onOpenFile: fn => ipcRenderer.on('open-file', (_e, file) => fn(file))
})
