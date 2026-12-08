'use strict';

/**
 * PDF 唯一 docId + 恢复共享源 + 批改强校验专项（真实浏览器）。
 * 运行：node test/pdf-docid-check.js（或用 test/.tmp-runner.js 指定 RUN_TEST）
 *
 * 覆盖：
 *   1. 同名/同大小 PDF 导入时生成不同 docKey；
 *   2. 恢复后所有页都持有共享 PDF，且缓存丢失时仍能渲染非首页；
 *   3. 归档索引只写真实落盘 JPG，页级 PDF 名统一；
 *   4. 批改前缺页强校验明确报错，不静默少卷。
 */
const fs = require('fs');
const path = require('path');
const CDP_PORT = Number(process.env.CDP_PORT || 9395);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5295/';
const PDF_B64 = fs.readFileSync(path.join(__dirname, '.pdf-fixture-4p.pdf')).toString('base64');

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
      throw new Error((d.exception && (d.exception.description || d.exception.value)) || d.text);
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
  try {
    localStorage.setItem('answer-sheet-grader.settings.v1', JSON.stringify({
      currentTask: { id: 'T_DOCID', examName: 'PDF身份测试', createdAt: 1700000000000, updatedAt: 1700000000000, imagesCleaned: false, cleanedAt: 0 }
    }));
  } catch (e) {}
  var bin = atob('${PDF_B64}');
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  window.__pdfBytes = bytes;
  var docKey = 'pdf-test-doc-1';
  var pdfName = '_source_' + docKey + '.pdf';
  var files = [];
  for (var p = 1; p <= 4; p++) {
    files.push({
      id: 'p' + p,
      name: 'same.pdf-第' + p + '页.jpg',
      size: 1024,
      status: 'pending',
      pdfPage: p,
      pdfSourceName: 'same.pdf',
      pdfSourceArchiveName: pdfName,
      archiveName: 'p' + p + '.jpg',
      _pdfRef: { docKey: docKey, pageNo: p, baseName: 'same.pdf' }
    });
  }
  var manifest = {
    id: 'T_DOCID', examName: 'PDF身份测试', createdAt: 1700000000000, updatedAt: 1700000000000,
    activeFileId: 'p1', files: files,
    originalIndex: [{ name: pdfName, ownerId: 'p1', role: 'pdf' }],
    snapshot: {}
  };
  window.WenyanArchive = {
    available: true,
    listTasks: function(){ return Promise.resolve({ tasks: [{ id: 'T_DOCID', examName: 'PDF身份测试', sheetCount: 4, gradedCount: 0, fileCount: 4, updatedAt: 1700000000000, imagesCleaned: false }] }); },
    loadTask: function(){ return Promise.resolve({ ok: true, manifest: manifest, originals: [{ name: pdfName, ownerId: 'p1', role: 'pdf', bytes: bytes }], dir: 'mock' }); },
    saveTask: function(){ return Promise.resolve({ ok: true, taskId: 'T_DOCID', done: true }); },
    updateTask: function(){ return Promise.resolve({ ok: true }); },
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
  for (let i = 0; i < 60; i++) {
    const ready = await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined' && typeof loadArchivedTask === 'function'`);
    if (ready) break;
    await sleep(250);
  }

  console.log('① 每份 PDF 独立 docKey');
  const keys = await cdp.eval(`(async function(){
    window.__pdfKeys = [];
    window.__origGetPdfDoc = window.getPdfDoc;
    window.getPdfDoc = async function(file, forcedKey){
      window.__pdfKeys.push(forcedKey || 'legacy');
      return { key: forcedKey || 'legacy', pdf: { numPages: 2 } };
    };
    await pdfToSourceFiles(new File(['aaaa'], 'same.pdf', { type: 'application/pdf' }));
    await pdfToSourceFiles(new File(['bbbb'], 'same.pdf', { type: 'application/pdf' }));
    window.getPdfDoc = window.__origGetPdfDoc;
    return window.__pdfKeys;
  })()`);
  assert(keys.length === 2 && keys[0] !== keys[1] && keys.every((k) => String(k).indexOf('pdf-') === 0),
    '同名 PDF 生成两个不同 docKey', keys);

  console.log('② 恢复后所有页共享 PDF，缓存丢失也能渲染非首页');
  await cdp.eval(`(function(){ window.__loadPromise = loadArchivedTask('T_DOCID'); return 'started'; })()`);
  await cdp.eval(`window.__loadPromise.then(function(){ return true; })`);
  const restored = await cdp.eval(`({
    total: state.files.length,
    shared: state.files.every(function(f){ return !!f.pdfOriginalFile && f._pdfRef.docKey === 'pdf-test-doc-1'; }),
    sameFile: state.files.every(function(f){ return f.pdfOriginalFile === state.files[0].pdfOriginalFile; }),
    map: PDF_FILES_BY_DOCKEY.has('pdf-test-doc-1'),
    cache: PDF_DOC_CACHE.has('pdf-test-doc-1'),
    errors: state.pdfRestoreErrors.length
  })`);
  assert(restored.total === 4 && restored.shared && restored.sameFile && restored.map && restored.cache && restored.errors === 0,
    '恢复后 4 页都持有同一份共享 PDF，无预加载错误', restored);

  const page2 = await cdp.eval(`(async function(){
    destroyAllPdfDocs(); // 模拟缓存/全局映射丢失，页自身的 pdfOriginalFile 仍在
    var f = state.files[1];
    await ensureMaterialized(f);
    return { pageNo: f._pdfRef.pageNo, jpeg: f.dataUrl.indexOf('data:image/jpeg') === 0, source: !!f.sourceFile };
  })()`);
  assert(page2.pageNo === 2 && page2.jpeg && page2.source,
    '缓存丢失后第 2 页仍能从共享 PDF 渲染 JPEG', page2);

  console.log('③ 归档索引只写真实文件、PDF 名统一');
  const archive = await cdp.eval(`(function(){
    var m = window.TaskArchive.buildManifest(state, state.currentTask);
    var fileIdx = (m.originalIndex || []).filter(function(x){ return x.role === 'file'; });
    var pdfIdx = (m.originalIndex || []).filter(function(x){ return x.role === 'pdf'; });
    var pdfNames = Array.from(new Set(m.files.map(function(f){ return f.pdfSourceArchiveName; })));
    return { fileIndexCount: fileIdx.length, pdfIndexCount: pdfIdx.length, pdfName: pdfIdx[0] && pdfIdx[0].name, pageNames: pdfNames.length };
  })()`);
  assert(archive.fileIndexCount === 1 && archive.pdfIndexCount === 1
    && archive.pdfName === '_source_pdf-test-doc-1.pdf' && archive.pageNames === 1,
  '只索引已物化页，4 页统一指向同一份 PDF', archive);

  console.log('④ 批改前缺页强校验');
  const strict = await cdp.eval(`(function(){
    var g = { id: 'g-bad', name: '缺页卷', files: [{ id: 'x', name: '缺页.jpg', _pdfRef: { pageNo: 3 }, dataUrl: '' }] };
    var msg = '';
    try { assertGroupsPrepared([g], '测试批次'); } catch (e) { msg = e.message; }
    return msg;
  })()`);
  assert(strict.indexOf('未能加载') >= 0 && strict.indexOf('第 3 页') >= 0 && strict.indexOf('静默跳过') >= 0,
    '缺页时明确报错并点出页号，不静默跳过', { msg: strict.slice(0, 80) });

  console.log('\n通过 4 组断言，失败 0 组。');
  process.exit(0);
})().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
