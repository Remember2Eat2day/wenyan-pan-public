'use strict';
/**
 * Electron 主进程：把本地网页 + Node 服务打成一个独立桌面程序。
 * 职责：
 *   1. 单实例锁，避免重复打开；
 *   2. 启动内嵌 HTTP 服务（固定端口）——端口稳定是 localStorage 持久化的前提：
 *      localStorage 按 origin(协议+主机+端口) 隔离，端口每次变化会导致之前保存的
 *      答案、评分细则等配置读不到（表现为"退出后数据清空"）；
 *   3. 创建独立窗口加载本地工作台；
 *   4. 管理窗口生命周期，退出时关闭服务。
 */

const { app, BrowserWindow, dialog, Menu, shell, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');

// 内嵌服务模块（server.js 已导出 start()/stop()）
const server = require('../server.js');
// 任务归档服务：通过 preload 向渲染页暴露受控文件接口
const archive = require('./archive.js');
archive.register();

const isDev = !app.isPackaged;
let mainWindow = null;
let serverHandle = null;
let serverStarting = null;

/** 桌面版基准端口。固定端口保证浏览器 origin 稳定，从而持久化 localStorage 数据。 */
const BASE_PORT = 5198;

/* ------------------------- 界面自适应缩放（任务 A） -------------------------
 * 背景：Windows 系统缩放 300% 时 Chromium 的 devicePixelRatio=3，1920 物理屏上
 * CSS 视口只剩约 640px，比窗口 minWidth:960 还小，功能区被挤爆。
 * 做法：启动时按「物理屏宽 / 1280 / devicePixelRatio」算自动档并吸附到离散档，
 * 在 ready-to-show 里 show() 之前用 webContents.setZoomFactor 应用，避免跳变。
 * 手动档 > 自动档；手动值缓存到 userData 文件，供下次启动在首帧前读取。
 * 上限锁 1.0（放大档会把小屏推进 innerWidth<=760 窄屏分支，见 A4.1）。
 */
const ZOOM_TIERS = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0];
let applyingZoom = false; // 挡住我们自己 setZoomFactor 触发的 zoom-changed，避免误判为手动档

function zoomFile() {
  try { return path.join(app.getPath('userData'), 'grader-uiscale.json'); }
  catch (_) { return path.join(__dirname, 'grader-uiscale.json'); }
}

function readZoomPref() {
  try {
    const o = JSON.parse(fs.readFileSync(zoomFile(), 'utf8'));
    if (o && o.mode === 'manual' && Number.isFinite(Number(o.factor))) {
      return { mode: 'manual', factor: clampZoom(Number(o.factor)) };
    }
  } catch (_) { /* 读不到就按自动 */ }
  return { mode: 'auto', factor: null };
}

function writeZoomPref(o) {
  try { fs.writeFileSync(zoomFile(), JSON.stringify(o), 'utf8'); }
  catch (_) { /* 无法写文件不影响主流程 */ }
}

function clampZoom(v) { return Math.max(0.5, Math.min(1.0, Number(v) || 1)); }

/** 吸附到离散档（就近），非整数倍小数缩放会让文字栅格化发虚。 */
function snapZoomTier(v) {
  let best = ZOOM_TIERS[ZOOM_TIERS.length - 1], bd = Infinity;
  for (const t of ZOOM_TIERS) { const d = Math.abs(t - v); if (d < bd) { bd = d; best = t; } }
  return best;
}

/** 自动档：物理屏宽 / 1280 / devicePixelRatio。物理宽 = DIP 宽 × scaleFactor，
 *  除以 scaleFactor 后即 DIP 宽 / 1280，与 devicePixelRatio 无关但等价于文档公式。 */
function computeAutoZoom() {
  try {
    const d = screen.getPrimaryDisplay();
    return snapZoomTier(clampZoom(d.size.width / 1280));
  } catch (_) { return 1.0; }
}

function effectiveZoom() {
  const p = readZoomPref();
  if (p.mode === 'manual') return p.factor;
  return computeAutoZoom();
}

function applyZoomToWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  applyingZoom = true;
  try { mainWindow.webContents.setZoomFactor(effectiveZoom()); }
  catch (_) { /* noop */ }
  setTimeout(() => { applyingZoom = false; }, 200);
}

function zoomSnapshot() {
  const p = readZoomPref();
  return { mode: p.mode, manual: p.factor, auto: computeAutoZoom(), effective: effectiveZoom(), tiers: ZOOM_TIERS };
}

/** 记录上次使用的端口，确保重启后仍用同一端口（origin 不变 → localStorage 数据可读回）。 */
function portFile() {
  try { return path.join(app.getPath('userData'), 'grader-port.json'); }
  catch (_) { return path.join(__dirname, 'grader-port.json'); }
}

function readSavedPort() {
  try {
    const raw = JSON.parse(fs.readFileSync(portFile(), 'utf8'));
    const p = Number(raw && raw.port);
    return p >= 1024 && p <= 65535 ? p : 0;
  } catch (_) { return 0; }
}

function savePort(p) {
  try { fs.writeFileSync(portFile(), JSON.stringify({ port: p }), 'utf8'); }
  catch (_) { /* 无法写文件时不影响主流程 */ }
}

/** 测试端口是否空闲。 */
function isPortFree(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => tester.close(() => resolve(true)));
    tester.listen(port, '127.0.0.1');
  });
}

/** 选定一个稳定的端口：优先沿用上次的，其次基准端口，再顺延。 */
async function pickStablePort() {
  const saved = readSavedPort();
  if (saved && await isPortFree(saved)) return saved;
  for (let p = BASE_PORT; p < BASE_PORT + 50; p++) {
    if (await isPortFree(p)) { savePort(p); return p; }
  }
  return 0; // 让 server.start 走默认端口并抛出可诊断错误
}

/** 图标路径：打包后从 resources 读取，开发时用 build 目录。 */
function iconPath() {
  const candidates = isDev
    ? [path.join(__dirname, '..', 'build', 'icon.ico')]
    : [
        path.join(process.resourcesPath, 'icon.ico'),
        path.join(__dirname, '..', 'build', 'icon.ico')
      ];
  for (const p of candidates) { try { if (fs.existsSync(p)) return p; } catch (_) { /* noop */ } }
  return undefined; // 没有图标也能启动（用 Electron 默认图标）
}

/** 启动内嵌服务，复用同一个 Promise 防止重复启动。 */
function ensureServer() {
  if (serverHandle) return Promise.resolve(serverHandle);
  if (serverStarting) return serverStarting;
  serverStarting = pickStablePort()
    .then((port) => server.start({ port, host: '127.0.0.1', quiet: false }))
    .then((h) => { savePort(h.port); serverHandle = h; serverStarting = null; return h; })
    .catch((err) => { serverStarting = null; throw err; });
  return serverStarting;
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: '文砚判',
    icon: iconPath(),
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      spellcheck: false
    }
  });

  mainWindow.loadURL(url);

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) { applyZoomToWindow(); mainWindow.show(); mainWindow.focus(); }
  });

  // A4.2：老师用「视图 → 放大/缩小/实际大小」或 Ctrl + +/−/0 改的缩放不会写进设置，
  // 下次启动会被自动值覆盖，用户会觉得"我调的不管用"。这里把当前 zoomFactor 落盘为手动档。
  // applyingZoom 挡住我们自己 setZoomFactor 触发的回调，避免自动档被误标成手动。
  mainWindow.webContents.on('zoom-changed', (_e, zoomFactor) => {
    if (applyingZoom) return;
    writeZoomPref({ mode: 'manual', factor: snapZoomTier(clampZoom(zoomFactor)) });
  });

  // A4.4：自动档是启动时一次性计算，换显示器/改系统缩放后需重算；手动档绝不重算。
  const recomputeAutoZoom = () => { if (readZoomPref().mode !== 'manual') applyZoomToWindow(); };
  mainWindow.on('focus', recomputeAutoZoom);
  mainWindow.on('resize', recomputeAutoZoom);

  // 导航白名单：主窗口只允许停留在内嵌本地服务上。preload 暴露了 high-privilege 的
  // 归档文件 API（读写/删除任务目录），一旦页面被导航到外部站点，这些能力会被继承，
  // 因此必须拦截任意跳转，否则等于把本地文件读写权交给了外部页面。
  const isAllowedUrl = (target) => {
    try {
      const u = new URL(target);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      const host = u.hostname;
      if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return false;
      // 端口必须命中内嵌服务端口，防止同机其它服务页面继承 preload 能力。
      const expectedPort = new URL(url).port;
      return !expectedPort || u.port === expectedPort || (!u.port && expectedPort === '80');
    } catch (_) { return false; }
  };
  const openExternally = (target) => {
    if (/^https?:\/\//i.test(target)) {
      try { shell.openExternal(target); } catch (_) { /* 系统浏览器不可用则忽略 */ }
    }
  };
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (isAllowedUrl(target)) return;
    event.preventDefault();
    openExternally(target);
  });
  // 主 frame 的跳转已由 will-navigate 处理并开浏览器；这里只拦子 frame，避免重复打开。
  mainWindow.webContents.on('will-frame-navigate', (event, details) => {
    if (details.isMainFrame || isAllowedUrl(details.url)) return;
    event.preventDefault();
  });

  // 外部链接用系统浏览器打开，不在应用窗口内导航
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (!isAllowedUrl(target)) openExternally(target);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

/** 简单菜单：文件(退出) / 视图(刷新、开发者工具) / 帮助(关于)。 */
function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '重新加载', accelerator: 'CmdOrCtrl+R', click: () => { if (mainWindow) mainWindow.reload(); } },
        { type: 'separator' },
        { label: '退出', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { role: 'resetZoom', label: '实际大小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        ...(isDev ? [{ type: 'separator' }, { role: 'toggleDevTools', label: '开发者工具' }] : [])
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于',
              message: '文砚判 v' + server.VERSION,
              detail: '本地离线运行，图片与数据不上传；模型接口由「全局设置」自行配置。'
            });
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// 单实例锁：第二个实例直接退出
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    buildMenu();
    try {
      const h = await ensureServer();
      createWindow(h.url);
    } catch (err) {
      dialog.showErrorBox('启动失败', '本地服务启动失败：' + (err && err.message ? err.message : String(err)));
      app.quit();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && serverHandle) createWindow(serverHandle.url);
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// 退出握手：一次性阅卷未导出成绩时，先问渲染进程是否允许退出。
// Electron 的 before-quit 不可异步等待，用 event.preventDefault() 暂停退出，
// 收到渲染进程 decision 后再决定真正退出或取消；带超时兜底防止渲染进程无响应卡死。
let exitDecisionPending = false;
let exitDecisionTimer = null;
// 已做出「确定退出」决定：finalizeQuit() 内部再调 app.quit() 会二次触发 before-quit，
// 此时必须无条件放行。旧实现只靠 exitDecisionPending 守卫，而 finalizeQuit 又把它
// 置回 false，导致二次进入时重新发起握手 → 重复弹确认 / 循环。用独立标志彻底切断。
let forceQuitting = false;

/* ------------------------- 考试分析卡导出（PDF 批量） -------------------------
 * 每个学生的报告卡是一段自包含 HTML；主进程用离屏 BrowserWindow 渲染后 printToPDF 落盘。
 * 渲染进程只负责拼 HTML 与选择目录，避免把 Chromium 打印能力暴露给页面。
 */
ipcMain.handle('wenyan-report:choose-dir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return { canceled: true };
  return { canceled: false, dir: r.filePaths[0] };
});
ipcMain.handle('wenyan-report:export', async (_e, payload) => {
  const items = payload && Array.isArray(payload.items) ? payload.items : [];
  const dir = String((payload && payload.dir) || '');
  if (!dir || !items.length) return { ok: false, message: '未选择目录或没有可导出的学生' };
  const { BrowserWindow: BW } = require('electron');
  const errors = [];
  let count = 0;
  for (const it of items) {
    const name = String(it.fileName || '报告').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
    const win = new BW({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    try {
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(String(it.html || '')));
      const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', preferCSSPageSize: true });
      fs.writeFileSync(path.join(dir, name + '.pdf'), pdf);
      count++;
    } catch (err) {
      errors.push(name + '：' + ((err && err.message) || String(err)));
    } finally {
      try { win.destroy(); } catch (_) { /* noop */ }
    }
  }
  return { ok: count > 0, count, errors };
});

function finalizeQuit() {
  if (exitDecisionTimer) { clearTimeout(exitDecisionTimer); exitDecisionTimer = null; }
  exitDecisionPending = false;
  forceQuitting = true;
  if (serverHandle) {
    try { server.stop(); } catch (_) { /* noop */ }
    serverHandle = null;
  }
  app.quit();
}

ipcMain.on('wenyan-exit:decision', (_e, allowed) => {
  if (!exitDecisionPending) return;
  if (allowed) finalizeQuit();
  else {
    // 用户取消退出：撤销本次握手，窗口继续运行
    if (exitDecisionTimer) { clearTimeout(exitDecisionTimer); exitDecisionTimer = null; }
    exitDecisionPending = false;
  }
});

/* ------------------------- 界面缩放 IPC（任务 A） ------------------------- */
ipcMain.handle('wenyan-zoom:get', () => zoomSnapshot());
ipcMain.handle('wenyan-zoom:set', (_e, payload) => {
  const mode = (payload && payload.mode === 'manual') ? 'manual' : 'auto';
  if (mode === 'manual') {
    writeZoomPref({ mode: 'manual', factor: snapZoomTier(clampZoom(payload && payload.factor)) });
  } else {
    writeZoomPref({ mode: 'auto', factor: null });
  }
  applyZoomToWindow();
  return zoomSnapshot();
});
// A4.3：打印 / 导出 PDF 前临时把缩放拉回 1，结束后恢复，避免缩放因子影响 @media print 版式。
ipcMain.handle('wenyan-zoom:print-begin', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    applyingZoom = true;
    try { mainWindow.webContents.setZoomFactor(1); } catch (_) { /* noop */ }
  }
  return true;
});
ipcMain.handle('wenyan-zoom:print-end', () => {
  applyingZoom = true;
  setTimeout(() => { applyZoomToWindow(); }, 30);
  return true;
});

app.on('before-quit', (event) => {
  // 已确定退出（finalizeQuit 触发的二次进入）：无条件放行，绝不再握手。
  if (forceQuitting) return;
  // 握手进行中又被重入，或没有窗口：直接放行，不重复发请求
  if (exitDecisionPending || !mainWindow || mainWindow.isDestroyed()) {
    if (serverHandle) {
      try { server.stop(); } catch (_) { /* noop */ }
      serverHandle = null;
    }
    return;
  }
  exitDecisionPending = true;
  event.preventDefault();
  try { mainWindow.webContents.send('wenyan-exit:request'); } catch (_) { finalizeQuit(); return; }
  // 8 秒无应答：兜底放行，避免界面卡死导致无法退出
  exitDecisionTimer = setTimeout(() => { if (exitDecisionPending) finalizeQuit(); }, 8000);
});
