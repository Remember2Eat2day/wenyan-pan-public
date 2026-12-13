'use strict';
/**
 * 端到端验证：答卷导入模块拆分 + PDF 逐页导入 + 助手提示清理。
 * 用法：node test/pdf-check.js
 * 需本机 Edge，CDP 驱动；PDF 由浏览器 printToPDF 现场生成，不依赖外部文件。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = Number(process.env.PDF_PORT || 5190);
const CDP_PORT = Number(process.env.PDF_CDP || 9247);
const APP_URL = 'http://127.0.0.1:' + PORT + '/';
const browserProfile = require('./browser-profile.js');
const PROFILE = process.env.PDF_PROFILE || browserProfile.cleanupOnExit(browserProfile.make('pdf'));
const PDF_PATH = path.join(__dirname, '.pdf-fixture.pdf');
const PDF4_PATH = path.join(__dirname, '.pdf-fixture-4p.pdf');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.waiting.has(msg.id)) {
        const { resolve, reject } = c.waiting.get(msg.id);
        c.waiting.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error('timeout ' + method)); } }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (_) {} }
}
async function openBrowser() {
  const args = ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + PROFILE, 'about:blank'];
  const proc = spawn(EDGE, args, { stdio: 'ignore' });
  for (let i = 0; i < 40; i++) {
    try { await getJSON('http://127.0.0.1:' + CDP_PORT + '/json'); return proc; } catch (_) { await sleep(250); }
  }
  throw new Error('CDP 未就绪');
}
async function closeBrowser(proc) { if (proc && !proc.killed) { try { proc.kill(); } catch (_) {} } await sleep(500); }
async function connectPage() {
  const targets = await getJSON('http://127.0.0.1:' + CDP_PORT + '/json');
  const page = targets.find((t) => t.type === 'page' && (t.url === 'about:blank' || t.url.startsWith('data:')))
    || targets.find((t) => t.type === 'page');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('DOM.enable');
  return cdp;
}

(async () => {
  const server = require('../server.js');
  const h = await server.start({ port: PORT, host: '127.0.0.1', quiet: true });
  console.log('服务端口:', h.port);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  const browser = await openBrowser();
  const cdp = await connectPage();
  let ok = true;
  const check = (name, pass, detail) => {
    console.log((pass ? '  ✓ ' : '  ✗ ') + name + (detail === undefined ? '' : ' → ' + JSON.stringify(detail)));
    if (!pass) ok = false;
  };
  let initialOtherPagesLazy = false;
  async function confirmPdfImport(mode, perSheet) {
    let open = false;
    for (let i = 0; i < 60; i++) {
      open = await cdp.eval('!document.querySelector("#pdfImportModal").hidden');
      if (open) break;
      await sleep(100);
    }
    if (!open) throw new Error('PDF 导入确认窗未出现');
    const per = perSheet
      ? `if (input) { input.value = '${perSheet}'; input.dispatchEvent(new Event('change', { bubbles: true })); }`
      : '';
    await cdp.eval(`(function(){
      const modal = document.querySelector('#pdfImportModal');
      const radio = modal.querySelector('input[name="pdfImportPageMode"][value="${mode || 'separate'}"]');
      if (radio) radio.checked = true;
      const input = modal.querySelector('#pdfImportPagesPerSheet');
      ${per}
      document.querySelector('#btnPdfImportConfirm').click();
    })()`);
    for (let i = 0; i < 100; i++) {
      const ready = await cdp.eval('state.files.length > 0 && !!state.files[0].dataUrl');
      if (ready) break;
      await sleep(100);
    }
    // 浏览器版不归档 → 导入即把每页烘成独立 JPG（app.js bakePdfPagesForReusable），等烘焙结束再判懒加载状态
    for (let i = 0; i < 150; i++) {
      const bakedAll = await cdp.eval('state.files.length > 0 && state.files.every(f => f._bakedStandalone)');
      if (bakedAll) break;
      await sleep(100);
    }
    initialOtherPagesLazy = await cdp.eval('state.files.slice(1).every(f => !f.dataUrl && !!f.sourceFile && !f._pdfRef)');
  }

  // 用浏览器原生打印能力生成两页 PDF 样例
  const html = '<html><body style="font:20px sans-serif"><h1>文砚判 PDF 测试 第1页</h1><p>16（1）示例作答</p>' +
    '<div style="page-break-after:always"></div><h1>文砚判 PDF 测试 第2页</h1><p>16（2）示例作答</p></body></html>';
  await cdp.send('Page.navigate', { url: 'data:text/html;charset=utf-8,' + encodeURIComponent(html) });
  await sleep(600);
  const pdf = await cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: false });
  fs.writeFileSync(PDF_PATH, Buffer.from(pdf.data, 'base64'));

  await cdp.eval('location.href = ' + JSON.stringify(APP_URL));
  await sleep(2200);
  await cdp.eval('localStorage.clear()');
  await cdp.eval('location.reload()');
  await sleep(2200);

  const nav = await cdp.eval(`(function(){
    const tabs = Array.from(document.querySelectorAll('#moduleTabs .module-tab'), (b) => b.dataset.module);
    switchModule('intake');
    const active = document.querySelector('.module.active').dataset.module;
    const visible = document.querySelector('.module.active #fileInput') !== null;
    const intakePanes = Array.from(document.querySelectorAll('.module.active .tab-pane'), (p) => p.dataset.pane);
    const galleryInIntake = !!document.querySelector('.module.active #intakeGallery');
    const cardsInIntake = !!document.querySelector('.module.active #sheetList');
    switchModule('grading');
    const gradingHasUpload = document.querySelector('.module.active #fileInput') !== null;
    const cardsInGrading = !!document.querySelector('.module.active #sheetList');
    const gradingPanes = Array.from(document.querySelectorAll('.module.active .tab-pane'), (p) => p.dataset.pane);
    const reviewTab = !!(document.querySelector('#gradingTabs .tab[data-tab="cards"]') &&
      document.querySelector('#gradingTabs .tab[data-tab="cards"]').textContent.indexOf('评阅情况') >= 0);
    return { tabs, active, visible, gradingHasUpload, intakePanes, gradingPanes,
      galleryInIntake, cardsInIntake, cardsInGrading, reviewTab,
      hint: !!document.querySelector('.assistant-input-hint') };
  })()`);
  check('答卷导入位于模块导航最上端且上传面板已迁入',
    nav.tabs[0] === 'intake' && nav.active === 'intake' && nav.visible && !nav.gradingHasUpload, nav);
  check('文件夹视图归答卷导入，评阅情况归试卷批改',
    nav.galleryInIntake && !nav.cardsInIntake && nav.cardsInGrading && nav.reviewTab &&
    nav.intakePanes[0] === 'gallery' && nav.gradingPanes[0] === 'cards', nav);
  check('助手底部无用提示已删除', nav.hint === false, nav);

  if (process.env.PDF_SHOT_DIR) {
    fs.mkdirSync(process.env.PDF_SHOT_DIR, { recursive: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const module of ['intake', 'grading', 'assistant']) {
      await cdp.eval(`switchModule('${module}')`);
      await sleep(300);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(process.env.PDF_SHOT_DIR, module + '.png'), Buffer.from(shot.data, 'base64'));
    }
  }

  const doc = await cdp.send('DOM.getDocument');
  const found = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' });
  await cdp.send('DOM.setFileInputFiles', { nodeId: found.nodeId, files: [PDF_PATH] });
  await cdp.eval('document.getElementById("fileInput").dispatchEvent(new Event("change", { bubbles: true }))');
  await confirmPdfImport('separate');

  const snapshot = `(async function(){
    await Promise.all(state.files.map(function(f){ return ensureMaterialized(f); }));
    const saved = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}');
    return {
      mode: state.pdfPageMode,
      count: state.files.length,
      names: state.files.map((f) => f.name),
      cont: state.files.map((f) => !!f.continuation),
      firstDataOk: !!(state.files[0] && String(state.files[0].dataUrl || '').indexOf('data:image/jpeg') === 0),
      firstSourceOk: !!(state.files[0] && state.files[0].sourceFile && state.files[0].sourceFile.type === 'image/jpeg'),
      allPagesJpeg: state.files.every((f) => f.sourceFile && f.sourceFile.type === 'image/jpeg' && !!f.dataUrl),
      pdfPages: state.files.map((f) => f.pdfPage),
      groups: buildGroups(true).length,
      groupPages: buildGroups(true).map((g) => g.files.length),
      errors: state.files.map((f) => f.error || null),
      optDisabled: Array.from(document.querySelectorAll('input[name="pdfPageMode"]')).every((r) => r.disabled),
      idle: document.querySelector('#pdfPageModeBox').classList.contains('is-idle'),
      checked: (document.querySelector('input[name="pdfPageMode"]:checked') || {}).value,
      perSheet: (document.querySelector('#pdfPagesPerSheet') || {}).value,
      perSheetDisabled: !!(document.querySelector('#pdfPagesPerSheet') || {}).disabled,
      savedMode: saved.pdfPageMode,
      savedPerSheet: saved.pdfPagesPerSheet
    };
  })()`;

  // 默认：每页单独一份
  const separate = await cdp.eval(snapshot);
  check('PDF 首页物化为 JPEG、其余页懒加载，默认每页各自作为一份答题卡',
    separate.mode === 'separate' && separate.count === 2 && separate.firstDataOk && separate.firstSourceOk && initialOtherPagesLazy
      && separate.cont[0] === false && separate.cont[1] === false
      && separate.groups === 2 && separate.groupPages.join(',') === '1,1'
      && separate.checked === 'separate' && separate.optDisabled === false
      && separate.perSheetDisabled === false && separate.idle === false,
    separate);

  const lastLazy = await cdp.eval(`(async function(){
    state.activeFileId = state.files[state.files.length - 1].id;
    renderPreview();
    for (let i = 0; i < 60 && !state.files[state.files.length - 1].dataUrl; i++) await new Promise(r => setTimeout(r, 50));
    const f = state.files[state.files.length - 1];
    return { dataOk: !!f.dataUrl, sourceType: f.sourceFile && f.sourceFile.type, pages: f.pdfPage,
      baked: !!f._bakedStandalone, pdfRef: !!f._pdfRef };
  })()`);
  check('浏览器版 PDF 导入即烘焙成独立 JPG，点开末页按需取回像素且不再持有 PDF 句柄',
    lastLazy.dataOk === true && lastLazy.sourceType === 'image/jpeg'
      && lastLazy.baked === true && lastLazy.pdfRef === false && lastLazy.pages === 0, lastLazy);

  // 侧栏默认改为每 2 页合并，但确认窗里选「每页独立」：必须以本次选择为准，默认值不变
  await cdp.eval(`(function(){
    const input = document.querySelector('#pdfPagesPerSheet');
    input.value = '2'; input.dispatchEvent(new Event('change', { bubbles: true }));
    state.files = []; state.activeFileId = null; renderSheetList(); renderPreview(); renderOcr();
    return true;
  })()`);
  await cdp.send('DOM.setFileInputFiles', { nodeId: found.nodeId, files: [PDF_PATH] });
  await cdp.eval('document.getElementById("fileInput").dispatchEvent(new Event("change", { bubbles: true }))');
  await confirmPdfImport('separate');
  const override = await cdp.eval(snapshot);
  check('确认窗选择仅本次生效：默认每 2 页合并仍按每页独立导入',
    override.mode === 'chunk' && override.checked === 'chunk' && override.perSheet === '2'
      && override.count === 2 && override.cont.join(',') === 'false,false'
      && override.groups === 2 && override.groupPages.join(',') === '1,1', override);

  // 再次导入，这次在确认窗里选「每 2 页并入一份」
  await cdp.eval('state.files = []; state.activeFileId = null; renderSheetList(); renderPreview(); renderOcr();');
  await cdp.send('DOM.setFileInputFiles', { nodeId: found.nodeId, files: [PDF_PATH] });
  await cdp.eval('document.getElementById("fileInput").dispatchEvent(new Event("change", { bubbles: true }))');
  await confirmPdfImport('chunk', 2);
  const merged = await cdp.eval(snapshot);
  check('确认窗选择「每 2 页并入一份」后多页合并为一份答题卡',
    merged.mode === 'chunk' && merged.count === 2
      && merged.cont[0] === false && merged.cont[1] === true
      && merged.groups === 1 && merged.groupPages.join(',') === '2'
      && merged.checked === 'chunk' && merged.perSheet === '2', merged);

  // 持久化：刷新后选择仍在
  const persisted = await cdp.eval(`(function(){
    const saved = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}');
    return { savedMode: saved.pdfPageMode, savedPerSheet: saved.pdfPagesPerSheet, memoryMode: state.pdfPageMode };
  })()`);
  check('PDF 归组方式与每份页数写入 localStorage 并在内存中生效',
    persisted.savedMode === 'chunk' && persisted.savedPerSheet === 2 && persisted.memoryMode === 'chunk', persisted);
  await cdp.eval('location.reload()');
  await sleep(2200);
  const afterReload = await cdp.eval(`(function(){
    return {
      mode: state.pdfPageMode,
      checked: (document.querySelector('input[name="pdfPageMode"]:checked') || {}).value,
      perSheet: (document.querySelector('#pdfPagesPerSheet') || {}).value,
      perSheetDisabled: !!(document.querySelector('#pdfPagesPerSheet') || {}).disabled,
      disabled: Array.from(document.querySelectorAll('input[name="pdfPageMode"]')).every((r) => r.disabled),
      idle: document.querySelector('#pdfPageModeBox').classList.contains('is-idle')
    };
  })()`);
  check('刷新后默认归组与页数保留，侧栏选项始终可编辑',
    afterReload.mode === 'chunk' && afterReload.checked === 'chunk' && afterReload.perSheet === '2'
      && afterReload.perSheetDisabled === false && afterReload.disabled === false && afterReload.idle === false, afterReload);

  // 导入后逐张微调仍可用：本次确认合并后把第二页改回独立成卷
  const doc2 = await cdp.send('DOM.getDocument');
  const found2 = await cdp.send('DOM.querySelector', { nodeId: doc2.root.nodeId, selector: '#fileInput' });
  await cdp.send('DOM.setFileInputFiles', { nodeId: found2.nodeId, files: [PDF_PATH] });
  await cdp.eval('document.getElementById("fileInput").dispatchEvent(new Event("change", { bubbles: true }))');
  await confirmPdfImport('chunk', 2);
  const tweaked = await cdp.eval(`(function(){
    const before = buildGroups(true).length;
    state.files[1].continuation = false;
    renderSheetList();
    return {
      before: before,
      after: buildGroups(true).length,
      groupPages: buildGroups(true).map((g) => g.files.length),
      modeKept: state.pdfPageMode
    };
  })()`);
  check('导入后逐张「独立成卷」微调仍生效，且不改变全局选项',
    tweaked.before === 1 && tweaked.after === 2 && tweaked.groupPages.join(',') === '1,1'
      && tweaked.modeKept === 'chunk', tweaked);

  // 每 N 页一组：4 页 PDF，仅在确认窗里选 N=3；侧栏默认仍保持 2 页。
  const html4 = '<html><body style="font:20px sans-serif">'
    + '<h1>第1页</h1><div style="page-break-after:always"></div>'
    + '<h1>第2页</h1><div style="page-break-after:always"></div>'
    + '<h1>第3页</h1><div style="page-break-after:always"></div>'
    + '<h1>第4页</h1></body></html>';
  await cdp.send('Page.navigate', { url: 'data:text/html;charset=utf-8,' + encodeURIComponent(html4) });
  await sleep(600);
  const pdf4 = await cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: false });
  fs.writeFileSync(PDF4_PATH, Buffer.from(pdf4.data, 'base64'));
  await cdp.eval('location.href = ' + JSON.stringify(APP_URL));
  await sleep(2200);
  const doc3 = await cdp.send('DOM.getDocument');
  const found3 = await cdp.send('DOM.querySelector', { nodeId: doc3.root.nodeId, selector: '#fileInput' });
  await cdp.send('DOM.setFileInputFiles', { nodeId: found3.nodeId, files: [PDF4_PATH] });
  await cdp.eval('document.getElementById("fileInput").dispatchEvent(new Event("change", { bubbles: true }))');
  await confirmPdfImport('chunk', 3);
  const chunked = await cdp.eval(snapshot);
  check('确认窗选每 3 页并入一份，末组不足 3 页独立成卷，默认仍是 2 页',
    chunked.count === 4 && chunked.cont.join(',') === 'false,true,true,false'
      && chunked.groups === 2 && chunked.groupPages.join(',') === '3,1'
      && chunked.checked === 'chunk' && chunked.perSheet === '2'
      && chunked.savedPerSheet === 2, chunked);

  console.log(ok ? '\n✅ 通过：模块拆分、PDF 导入与助手提示清理正常' : '\n❌ 失败：存在不符合预期的项');
  cdp.close();
  await closeBrowser(browser);
  await server.stop();
  try { fs.rmSync(PDF_PATH, { force: true }); } catch (_) {}
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('验证异常:', e); process.exit(2); });
