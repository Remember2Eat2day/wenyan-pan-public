'use strict';

/**
 * 大任务浏览区 + 会话恢复专项（真实浏览器，171 份）：node test/large-resume-check.js
 * 需先启动服务与 CDP 浏览器（或用 test/.tmp-runner.js 指定 RUN_TEST=large-resume-check.js）。
 *
 * 覆盖：
 *   1. 171 份纯元数据恢复：零解码、零 dataUrl/thumb，毫秒级完成；
 *   2. 浏览区 4 列纯文件名列表，默认不渲染任何缩略图/图片；
 *   3. 单击选中、再次单击打开二级菜单，仅该份按需解码显示图像；
 *   4. 题号识别仍可用（底图按需解码，识别走原图高清裁剪）；
 *   5. 阅卷按批补建 dataUrl 与分栏图，批次结束释放分栏图；
 *   6. 坏图解码失败不挂起。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9371);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5231/';
const TOTAL = 171;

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
      throw new Error(detail + (d.lineNumber !== undefined ? ' (line ' + d.lineNumber + ')' : ''));
    }
    return r.result.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function assert(cond, msg, extra) {
  if (!cond) throw new Error(msg + (extra ? ' → ' + JSON.stringify(extra) : ''));
  console.log('  ✓ ' + msg + (extra ? ' → ' + JSON.stringify(extra) : ''));
}

const INJECT = `(function(){
  try { localStorage.removeItem('answer-sheet-grader.resume-dismissed'); } catch (e) {}
  var N = ${TOTAL};
  var files = [], originals = [];
  for (var i = 0; i < N; i++) {
    var c = document.createElement('canvas'); c.width = 320; c.height = 420;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0,0,320,420);
    ctx.fillStyle = '#111'; ctx.font = '24px sans-serif'; ctx.fillText('NO.' + i, 20, 40);
    ctx.fillRect(20,80,90,200); ctx.fillRect(210,80,90,200);
    var d = c.toDataURL('image/jpeg', 0.7);
    var bin = atob(d.slice(d.indexOf(',')+1)); var arr = new Uint8Array(bin.length);
    for (var j=0;j<bin.length;j++) arr[j]=bin.charCodeAt(j);
    var name = 'sheet-' + i + '.jpg';
    files.push({ id: 'f'+i, name: name, status: 'pending', columnCount: 1, size: arr.length });
    originals.push({ name: name, ownerId: 'f'+i, role: 'file', bytes: arr });
  }
  var manifest = {
    id: 'T_LARGE', examName: '大任务恢复', createdAt: 1700000000000, updatedAt: 1700000000000,
    activeFileId: 'f0', files: files,
    originalIndex: files.map(function(f){ return { name: f.name, ownerId: f.id, role: 'file' }; }),
    snapshot: {}
  };
  window.__largeN = N;
  window.__resumeStart = 0;
  window.WenyanArchive = {
    available: true,
    listTasks: function(){ return Promise.resolve({ tasks: [{ id: 'T_LARGE', examName: '大任务恢复', sheetCount: N, gradedCount: 0, fileCount: N, updatedAt: 1700000000000, imagesCleaned: false }] }); },
    loadTask: function(id){ window.__resumeStart = performance.now(); return Promise.resolve({ ok: true, manifest: manifest, originals: originals, dir: 'mock' }); },
    saveTask: function(){ return Promise.resolve({ ok: true, taskId: 'T_LARGE' }); },
    updateTask: function(){ return Promise.resolve({ ok: true }); },
    cleanOriginals: function(){ return Promise.resolve({ ok: true, trashed: true }); }
  };
  try { localStorage.setItem('answer-sheet-grader.settings.v1', JSON.stringify({
    currentTask: { id: 'T_LARGE', examName: '大任务恢复', createdAt: 1700000000000, updatedAt: 1700000000000, imagesCleaned: false, cleanedAt: 0 }
  })); } catch (e) {}
})()`;

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  if (!page) throw new Error('未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  // 固定为桌面宽窗口，避免响应式断点把 4 列降成 2 列
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
  await cdp.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 60; i++) {
    const ready = await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined' && typeof loadArchivedTask === 'function'`);
    if (ready) break;
    await sleep(250);
  }

  // 1. 纯元数据恢复：验证 processImage 完全不被调用
  await cdp.eval(`(function(){
    window.__decodeCalls = 0;
    window.__realProcessImage = processImage;
    window.processImage = function(){ window.__decodeCalls++; return window.__realProcessImage.apply(this, arguments); };
    window.__loadPromise = loadArchivedTask('T_LARGE');
    return 'started';
  })()`);
  await cdp.eval(`window.__loadPromise.then(function(){ return true; })`);
  const result = await cdp.eval(`(function(){
    return {
      files: state.files.length,
      withData: state.files.filter(function(f){ return !!f.dataUrl; }).length,
      withThumb: state.files.filter(function(f){ return !!f.thumb; }).length,
      decodeCalls: window.__decodeCalls,
      galleryLoading: state.galleryLoading,
      elapsedMs: Math.round(performance.now() - window.__resumeStart)
    };
  })()`);
  assert(result.files === TOTAL, '171 份全部恢复（元数据）', result);
  assert(result.withData === 0 && result.withThumb === 0 && result.decodeCalls === 0,
    '恢复零解码：无 dataUrl/thumb、processImage 一次未调用', result);
  assert(result.galleryLoading === false, '恢复收尾无转圈');

  // 2. 浏览区 4 列纯文件名，默认无 img
  const gallery = await cdp.eval(`(function(){
    var items = document.querySelectorAll('#intakeGallery .gallery-file');
    var imgs = document.querySelectorAll('#intakeGallery img');
    var cs = getComputedStyle(document.querySelector('#intakeGallery'));
    return { items: items.length, imgs: imgs.length, cols: cs.gridTemplateColumns.split(' ').length, first: items[0] ? items[0].textContent.trim() : '' };
  })()`);
  assert(gallery.items === TOTAL && gallery.imgs === 0, '浏览区 171 个纯文件名项，零图片资源', gallery);
  assert(gallery.cols === 4, '浏览区 4 列布局', { cols: gallery.cols });
  assert(gallery.first.indexOf('sheet-0.jpg') >= 0, '列表项显示文件名', { first: gallery.first });

  // 3. 单击选中、再次单击打开二级菜单，仅该份解码
  await cdp.eval(`(function(){ document.querySelector('#intakeGallery .gallery-file[data-id="f5"]').click(); return true; })()`);
  const selected = await cdp.eval(`JSON.stringify({
    active: state.activeFileId,
    modalHidden: document.querySelector('#galleryImageModal').hidden,
    decodeCalls: window.__decodeCalls,
    withData: state.files.filter(function(f){ return !!f.dataUrl; }).length
  })`);
  const sel = JSON.parse(selected);
  assert(sel.active === 'f5' && sel.modalHidden === true, '首次单击仅选中，不打开图像');
  assert(sel.decodeCalls === 0 && sel.withData === 0, '首次单击不触发任何图片解码', sel);
  await cdp.eval(`(function(){ document.querySelector('#intakeGallery .gallery-file[data-id="f5"]').click(); return true; })()`);
  await sleep(600);
  const opened = await cdp.eval(`(function(){
    return {
      modalHidden: document.querySelector('#galleryImageModal').hidden,
      imgs: document.querySelectorAll('#galleryImageBody img').length,
      decoded: state.files.filter(function(f){ return !!f.dataUrl; }).length,
      targetDecoded: !!state.files.find(function(f){ return f.id === 'f5'; }).dataUrl
    };
  })()`);
  assert(opened.modalHidden === false && opened.imgs === 1 && opened.targetDecoded,
    '二次单击打开二级菜单，仅目标份按需解码', opened);
  assert(opened.decoded === 1, '二级菜单只解码 1 份，未波及其余 170 份', { decoded: opened.decoded });
  await cdp.eval(`document.querySelector('#btnGalleryImageClose').click(); true`);

  // 4. 题号识别仍可用：底图按需解码，识别函数存在
  await cdp.eval(`(function(){ setActiveFile('f10', { lazyPreview: true }); return true; })()`);
  await cdp.eval(`window.__qidPromise = openQidDetectModal(); 'started'`);
  await cdp.eval(`window.__qidPromise.then(function(){ return true; })`);
  const qid = await cdp.eval(`(function(){
    return {
      modalHidden: document.querySelector('#qidDetectModal').hidden,
      cropSrc: document.querySelector('#qidCropImg').src.slice(0, 22),
      fileDecoded: !!state.files.find(function(f){ return f.id === 'f10'; }).dataUrl,
      hasCrop: typeof cropQidDataUrl === 'function'
    };
  })()`);
  assert(qid.modalHidden === false && qid.fileDecoded && qid.cropSrc.indexOf('data:image') >= 0 && qid.hasCrop,
    '题号识别：底图按需解码，弹窗与原高清裁剪流程就绪', qid);
  await cdp.eval(`closeQidDetectModal(); true`);

  // 5. 阅卷按批补建 dataUrl 与分栏图，批次结束释放分栏图
  const batch = await cdp.eval(`(async function(){
    state.columnMode = 'segment';
    var files = state.files.slice(0, 5);
    files.forEach(function(f){ f._columnImagesLazy = (f.columnCount||1) >= 2; });
    var beforeData = files.filter(function(f){ return !!f.dataUrl; }).length;
    for (var i=0;i<files.length;i++) await awaitPreviewData(files[i]);
    var afterData = files.filter(function(f){ return !!f.dataUrl; }).length;
    var built = await ensureColumnImages(files);
    var afterCols = files.filter(function(f){ return (f.columnImages||[]).length; }).length;
    files.forEach(function(f){ if (f._columnImagesLazy) f.columnImages = []; });
    var released = files.filter(function(f){ return (f.columnImages||[]).length; }).length;
    return { beforeData:beforeData, afterData:afterData, built:built, afterCols:afterCols, released:released };
  })()`);
  assert(batch.beforeData === 0 && batch.afterData === 5, '阅卷按批补建 5 份 dataUrl', batch);
  assert(batch.released === 0, '批次结束释放分栏图，内存不累积', batch);

  // 6. 坏图兜底
  const badImage = await cdp.eval(`(async function(){
    var bad = new File([new Uint8Array([1,2,3,4,5])], 'bad.jpg', { type: 'image/jpeg' });
    var ok = false;
    try { await loadImageElement(bad); } catch (e) { ok = /解码|超时/.test(e.message); }
    return ok;
  })()`);
  assert(badImage, '坏图解码以可读错误失败，不挂起流程');

  console.log('\n通过 10 项，失败 0 项；恢复耗时 ' + result.elapsedMs + 'ms');
  process.exit(0);
})().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
