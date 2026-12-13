'use strict';

/**
 * 启动会话恢复（桌面版终态）的真实浏览器验证（可选）。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5216
 *   msedge --headless=new --remote-debugging-port=9353 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-resume-profile http://127.0.0.1:5216/
 *   CDP_PORT=9353 APP_URL=http://127.0.0.1:5216/ node test/resume-session-check.js
 *
 * 覆盖：桌面版 + currentTask 命中归档摘要时启动弹窗；「开始新会话」不加载不清数据；
 *       「继续上次阅卷」纯元数据秒恢复（零解码、零图片），首次单击仅选中，
 *       再次单击才在二级菜单按需加载图像；勾选「本场考试不再询问」后写 dismiss
 *       标记且不再弹；档案不可读时回退空会话不白屏。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9353);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5216/';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    require('http').get(url, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => resolve(JSON.parse(t)));
    }).on('error', reject);
  });
}

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.pending.has(msg.id)) {
        const { resolve, reject } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
    return c;
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const detail = d.exception && (d.exception.description || d.exception.value) || d.text;
      throw new Error(detail + (d.lineNumber !== undefined ? ` (line ${d.lineNumber})` : ''));
    }
    return r.result.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
  console.log('  ✓ ' + msg);
}

// 注入脚本：在 app.js 之前伪造桌面归档 API + 预置上次会话的 localStorage。
const INJECT = `(function(){
  window.__archiveUpdates = [];
  try { localStorage.removeItem('answer-sheet-grader.resume-dismissed'); } catch (e) {}
  try {
    localStorage.setItem('answer-sheet-grader.settings.v1', JSON.stringify({
      currentTask: { id: 'T1', examName: '期末考试', createdAt: 1700000000000, updatedAt: 1700000000000, imagesCleaned: false, cleanedAt: 0 }
    }));
  } catch (e) {}
  var png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), function(c){ return c.charCodeAt(0); });
  window.__resumeMockFail = false;
  window.WenyanArchive = {
    available: true,
    listTasks: function(){
      return Promise.resolve({ tasks: [{ id: 'T1', examName: '期末考试', sheetCount: 2, gradedCount: 0, fileCount: 2, updatedAt: 1700000000000, imagesCleaned: false }] });
    },
    loadTask: function(id){
      if (window.__resumeMockFail) return Promise.reject(new Error('mock: 目录缺失'));
      var files = [
        { id: 'f1', name: 'a.png', status: 'pending' },
        { id: 'f2', name: 'b.png', status: 'pending' }
      ];
      return Promise.resolve({
        ok: true,
        manifest: {
          id: id, examName: '期末考试', createdAt: 1700000000000, updatedAt: 1700000000000,
          activeFileId: 'f1',
          files: files,
          originalIndex: files.map(function(f){ return { name: f.name, ownerId: f.id, role: 'file' }; }),
          snapshot: {}
        },
        originals: [
          { name: 'a.png', ownerId: 'f1', role: 'file', bytes: png },
          { name: 'b.png', ownerId: 'f2', role: 'file', bytes: png }
        ]
      });
    },
    saveTask: function(){ return Promise.resolve({ ok: true, taskId: 'T1' }); },
    updateTask: function(p){
      window.__archiveUpdates.push({
        id: p.taskId,
        files: ((p.manifest && p.manifest.files) || []).length,
        intent: p.intent || ''
      });
      return Promise.resolve({ ok: true });
    },
    cleanOriginals: function(){ return Promise.resolve({ ok: true, trashed: true }); }
  };
})()`;

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  if (!page) throw new Error('未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
  await cdp.send('Page.navigate', { url: APP_URL });

  // 等 app.js 就绪
  for (let i = 0; i < 40; i++) {
    const ready = await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined' && typeof maybeOfferResumeSession === 'function'`);
    if (ready) break;
    await sleep(250);
  }

  console.log('① 启动弹窗触发');
  let shown = false;
  for (let i = 0; i < 20; i++) {
    shown = await cdp.eval(`(function(){ var m = document.querySelector('#resumeSessionModal'); return !!m && !m.hidden; })()`);
    if (shown) break;
    await sleep(250);
  }
  assert(shown, '桌面版 + currentTask 命中归档摘要 → 启动即弹「继续上次阅卷」弹窗');
  const info = await cdp.eval(`document.querySelector('#resumeSessionInfo').textContent`);
  assert(info.indexOf('期末考试') >= 0 && info.indexOf('2 份答卷') >= 0, '弹窗信息含考试名与答卷数：' + JSON.stringify(info.slice(0, 60)));
  assert(await cdp.eval(`state.taskSnapshotReady === false`), '启动后是空壳态：只有 currentTask，未持有任务快照');

  console.log('② 「开始新会话」：不加载、不清数据，也不写归档');
  await cdp.eval(`document.querySelector('#btnResumeNo').click()`);
  await sleep(300);
  const afterNo = await cdp.eval(`JSON.stringify({
    modalHidden: document.querySelector('#resumeSessionModal').hidden,
    files: state.files.length,
    taskId: state.currentTask && state.currentTask.id
  })`);
  const no = JSON.parse(afterNo);
  assert(no.modalHidden === true, '弹窗已关闭');
  assert(no.files === 0, '未加载任何答卷文件');
  assert(no.taskId === 'T1', 'currentTask 原样保留（卡片「继续」入口仍可用）');
  await sleep(1200); // 跨过 900ms 防抖窗口：空壳态不得触发任何归档写回
  const bootWrites = JSON.parse(await cdp.eval(`JSON.stringify(window.__archiveUpdates || [])`));
  assert(bootWrites.length === 0, '启动及取消恢复期间零 updateTask，磁盘 manifest 不会被空快照覆盖');

  console.log('③ 「继续上次阅卷」：纯元数据恢复 + 二次点击按需看图');
  // 拖慢解码，确保按需看图阶段能观察到加载态（恢复本身不应触发）
  await cdp.eval(`(function(){
    window.__decodeCalls = 0;
    window.__realProcessImage = window.processImage;
    window.processImage = function(){
      window.__decodeCalls++;
      return window.__realProcessImage.apply(this, arguments);
    };
    return true;
  })()`);
  await cdp.eval(`window.__resumePromise = maybeOfferResumeSession(); 'started'`);
  for (let i = 0; i < 20; i++) {
    shown = await cdp.eval(`(function(){ var m = document.querySelector('#resumeSessionModal'); return !!m && !m.hidden; })()`);
    if (shown) break;
    await sleep(250);
  }
  assert(shown, '再次触发时弹窗照常出现（未勾选不再询问）');
  await cdp.eval(`document.querySelector('#btnResumeYes').click()`);
  await cdp.eval(`window.__resumePromise`);
  await sleep(300);
  const after = await cdp.eval(`JSON.stringify({
    loading: state.galleryLoading,
    spinner: !!document.querySelector('.gallery-loading-spinner'),
    module: (function(){ var m = document.querySelector('.module[data-module="intake"]'); return m ? m.classList.contains('active') : false; })(),
    items: document.querySelectorAll('#intakeGallery .gallery-file').length,
    imgs: document.querySelectorAll('#intakeGallery img').length,
    files: state.files.length,
    dataUrl: !!state.files[0].dataUrl || !!state.files[1].dataUrl,
    decodeCalls: window.__decodeCalls,
    taskName: state.currentTask && state.currentTask.examName
  })`);
  const a = JSON.parse(after);
  assert(a.loading === false && a.spinner === false, '纯元数据恢复无转圈占位');
  assert(a.module === true, '已自动切到「答卷导入 → 答题卡浏览」');
  assert(a.files === 2 && a.items === 2 && a.imgs === 0, '答卷文件与纯文件名列表已恢复，默认零图片资源');
  assert(a.dataUrl === false && a.decodeCalls === 0, '恢复阶段零解码', a);
  assert(a.taskName === '期末考试', '任务信息已恢复');
  assert(await cdp.eval(`state.taskSnapshotReady === true`), '恢复成功后才重新开放归档写回');
  await sleep(1200);
  const restoreWrites = JSON.parse(await cdp.eval(`JSON.stringify(window.__archiveUpdates || [])`));
  assert(restoreWrites.length === 1 && restoreWrites[0].files === 2 && restoreWrites[0].intent === '',
    '恢复完成后才写回一次，且写回的是完整 2 份文件快照', restoreWrites);

  // 首次单击只选中；再次单击才在二级菜单加载图像
  await cdp.eval(`(function(){ document.querySelector('#intakeGallery .gallery-file[data-id="f2"]').click(); return true; })()`);
  const once = await cdp.eval(`JSON.stringify({
    active: state.activeFileId,
    modalHidden: document.querySelector('#galleryImageModal').hidden,
    decodeCalls: window.__decodeCalls
  })`);
  const o = JSON.parse(once);
  assert(o.active === 'f2' && o.modalHidden === true && o.decodeCalls === 0, '首次单击仅选中，不加载图片', o);
  await cdp.eval(`(function(){ document.querySelector('#intakeGallery .gallery-file[data-id="f2"]').click(); return true; })()`);
  let opened = null;
  for (let i = 0; i < 20; i++) {
    opened = await cdp.eval(`JSON.stringify({
      modalHidden: document.querySelector('#galleryImageModal').hidden,
      imgs: document.querySelectorAll('#galleryImageBody img').length,
      dataUrl: !!state.files.find(function(f){ return f.id === 'f2'; }).dataUrl,
      decodeCalls: window.__decodeCalls
    })`);
    if (JSON.parse(opened).imgs > 0) break;
    await sleep(250);
  }
  const im = JSON.parse(opened);
  assert(im.modalHidden === false && im.imgs === 1 && im.dataUrl && im.decodeCalls === 1,
    '再次单击打开二级菜单，仅该份按需解码', im);
  await cdp.eval(`document.querySelector('#btnGalleryImageClose').click(); true`);

  console.log('④ 勾选「本场考试不再询问」→ 写 dismiss 且不再弹');
  await cdp.eval(`window.__resumePromise = maybeOfferResumeSession(); 'started'`);
  for (let i = 0; i < 20; i++) {
    shown = await cdp.eval(`(function(){ var m = document.querySelector('#resumeSessionModal'); return !!m && !m.hidden; })()`);
    if (shown) break;
    await sleep(250);
  }
  assert(shown, '未勾选前照常弹窗');
  await cdp.eval(`document.querySelector('#chkResumeDismiss').checked = true; document.querySelector('#btnResumeNo').click()`);
  await sleep(200);
  const dismissed = await cdp.eval(`localStorage.getItem('answer-sheet-grader.resume-dismissed')`);
  assert(dismissed === 'T1', 'dismiss 标记已写入 localStorage：' + dismissed);
  await cdp.eval(`window.__resumePromise = maybeOfferResumeSession(); 'started'`);
  await sleep(600);
  shown = await cdp.eval(`(function(){ var m = document.querySelector('#resumeSessionModal'); return !!m && !m.hidden; })()`);
  assert(shown === false, '同一任务不再弹窗');

  console.log('⑤ 档案不可读 → 回退空会话并提示，不白屏');
  await cdp.eval(`localStorage.removeItem('answer-sheet-grader.resume-dismissed'); window.__resumeMockFail = true; window.__resumePromise = maybeOfferResumeSession(); 'started'`);
  for (let i = 0; i < 20; i++) {
    shown = await cdp.eval(`(function(){ var m = document.querySelector('#resumeSessionModal'); return !!m && !m.hidden; })()`);
    if (shown) break;
    await sleep(250);
  }
  await cdp.eval(`document.querySelector('#btnResumeYes').click()`);
  await cdp.eval(`window.__resumePromise`);
  await sleep(300);
  const fb = await cdp.eval(`JSON.stringify({
    taskId: state.currentTask && state.currentTask.id,
    toast: (function(){ var t = document.querySelector('#toast'); return (t && !t.hidden) ? t.textContent : ''; })(),
    bodyAlive: !!document.querySelector('#resumeSessionModal')
  })`);
  const f = JSON.parse(fb);
  assert(f.taskId === 'T1', 'currentTask 未被清空');
  assert(String(f.toast).indexOf('已以新会话开始') >= 0, '出现回退提示：' + JSON.stringify(String(f.toast).slice(0, 50)));
  assert(f.bodyAlive === true, '页面未白屏');

  console.log('\n通过：启动会话恢复弹窗、取消语义、纯元数据恢复、按需看图、不再询问与失败回退全部符合预期。');
  process.exit(0);
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
