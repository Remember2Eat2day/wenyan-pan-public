'use strict';
/** 受控暴露任务归档能力；渲染进程仍保持 nodeIntegration=false / contextIsolation=true。 */
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, payload) => ipcRenderer.invoke(channel, payload);

// 退出握手：主进程 before-quit 时询问渲染进程是否允许退出（一次性会话未导出成绩时拦截）。
// 独立于 WenyanArchive 命名空间，不改动既有 11 个归档方法。
contextBridge.exposeInMainWorld('WenyanShell', {
  onExitRequest: (cb) => ipcRenderer.on('wenyan-exit:request', () => cb()),
  exitDecision: (allowed) => ipcRenderer.send('wenyan-exit:decision', !!allowed)
});

// 界面自适应缩放（任务 A）：渲染进程只读/写偏好并请求主进程应用，实际 setZoomFactor 在主进程。
contextBridge.exposeInMainWorld('WenyanZoom', {
  available: true,
  get: () => ipcRenderer.invoke('wenyan-zoom:get'),
  set: (payload) => ipcRenderer.invoke('wenyan-zoom:set', payload),
  printBegin: () => ipcRenderer.invoke('wenyan-zoom:print-begin'),
  printEnd: () => ipcRenderer.invoke('wenyan-zoom:print-end')
});

// 考试分析卡导出：渲染进程拼 HTML + 选目录，主进程离屏窗口 printToPDF 落盘。
contextBridge.exposeInMainWorld('WenyanReport', {
  available: true,
  chooseDir: () => ipcRenderer.invoke('wenyan-report:choose-dir'),
  exportPdf: (payload) => ipcRenderer.invoke('wenyan-report:export', payload)
});

// 桌面版自绘窗口键（1.4.2）：原生标题栏去掉后，最小化 / 最大化 / 关闭由顶栏按钮触发。
// 浏览器版没有这个对象，界面据此保持隐藏。
contextBridge.exposeInMainWorld('WenyanWindow', {
  available: true,
  minimize: () => ipcRenderer.send('wenyan-win:minimize'),
  toggleMaximize: () => ipcRenderer.send('wenyan-win:toggle-maximize'),
  close: () => ipcRenderer.send('wenyan-win:close'),
  getState: () => ipcRenderer.invoke('wenyan-win:get-state'),
  onMaxState: (cb) => ipcRenderer.on('wenyan-win:max-state', (_e, maximized) => cb(!!maximized))
});

// 参考答案图取图（1.7.13）：唤起系统截图 + 读一次剪贴板图像。
// 浏览器版没有这个对象，界面据此隐藏「截图」按钮，粘贴与拖拽不受影响。
contextBridge.exposeInMainWorld('WenyanCapture', {
  available: true,
  snip: () => call('wenyan-capture:snip'),
  clipboardImage: (opts) => call('wenyan-capture:clipboard-image', opts)
});

contextBridge.exposeInMainWorld('WenyanArchive', {
  available: true,
  getConfig: () => call('wenyan-archive:get-config'),
  chooseRoot: () => call('wenyan-archive:choose-root'),
  setRoot: (root) => call('wenyan-archive:set-root', root),
  listTasks: () => call('wenyan-archive:list-tasks'),
  saveTask: (payload) => call('wenyan-archive:save-task', payload),
  updateTask: (payload) => call('wenyan-archive:update-task', payload),
  loadTask: (taskId) => call('wenyan-archive:load-task', taskId),
  cleanOriginals: (taskId) => call('wenyan-archive:clean-originals', taskId),
  renameTaskGroup: (from, to) => call('wenyan-archive:rename-task-group', { from, to }),
  deleteTaskGroup: (name) => call('wenyan-archive:delete-task-group', { name, recoverable: true }),
  recovery: (input) => call('wenyan-archive:recovery', input),
  moveTask: (taskId, to) => call('wenyan-archive:move-task', { taskId, to }),
  openFolder: (taskId) => call('wenyan-archive:open-folder', taskId),
  estimatePackage: (input) => call('wenyan-archive:estimate-package', input),
  exportPackage: (input) => call('wenyan-archive:export-package', input),
  inspectPackage: () => call('wenyan-archive:inspect-package'),
  importPackage: (input) => call('wenyan-archive:import-package', input)
});

// 仅在载入、变更凭据时同步调用，避免设置保存与异步密文回写乱序。
contextBridge.exposeInMainWorld('WenyanVault', {
  seal: value => ipcRenderer.sendSync('wenyan-vault', 'seal', value),
  open: value => ipcRenderer.sendSync('wenyan-vault', 'open', value)
});
