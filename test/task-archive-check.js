'use strict';
/**
 * 端到端验证：任务归档（自定义目录、考试名称分组、每次导入独立任务、
 * 关闭后恢复、只清理原图而保留成绩）。使用内存模拟的归档接口，不需要真实桌面文件权限。
 * 用法：node test/task-archive-check.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.ARCHIVE_PORT || 5298);
const CDP_PORT = Number(process.env.ARCHIVE_CDP || 9398);
const APP_URL = `http://127.0.0.1:${PORT}/`;
const browserProfile = require('./browser-profile.js');
const PROFILE = browserProfile.cleanupOnExit(browserProfile.make('task-archive'));
const PDF_PATH = path.join(__dirname, '.archive-fixture.pdf');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => { let b = ''; res.on('data', (d) => b += d); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }).on('error', reject);
  });
}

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
      this.ws.send(JSON.stringify({ id, method, params }));
      this.waiting.set(id, { resolve, reject });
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
  const proc = spawn(EDGE, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + PROFILE, 'about:blank'
  ], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { await getJSON(`http://127.0.0.1:${CDP_PORT}/json`); return proc; } catch (_) { await sleep(250); }
  }
  throw new Error('CDP 未就绪');
}

async function connectPage() {
  const targets = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = targets.find((t) => t.type === 'page' && (t.url === APP_URL || t.url.startsWith('about:blank')))
    || targets.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  return cdp;
}

const MOCK_SOURCE = `(function(){
  var mock = { root: 'C:/mock-wenyan-archive', tasks: Object.create(null) };
  window.__archiveMock = mock;
  // 1.2.27：新建考试的学段/学科必填，测试里用它代替鼠标点选。
  window.__pickImportScope = function(stage, subject){
    var g = document.querySelector('#importExamStage'), s = document.querySelector('#importExamSubject');
    if (g) { g.value = stage; g.dispatchEvent(new Event('change', { bubbles: true })); }
    if (s) { s.value = subject; s.dispatchEvent(new Event('change', { bubbles: true })); }
  };
  function summary(t) {
    var files = t.manifest.files || [];
    var sheets = 0, graded = 0, review = 0;
    var inSheet = false, sheetHasGrade = false, sheetHasReview = false;
    files.forEach(function(f){
      if (!inSheet || !f || !f.continuation) {
        sheets++;
        inSheet = true;
        sheetHasGrade = false;
        sheetHasReview = false;
      }
      var res = f && f.result;
      if (res && !sheetHasGrade) { graded++; sheetHasGrade = true; }
      if (res && !sheetHasReview && Array.isArray(res.results)) {
        review += res.results.filter(function(r){ return r.status === 'review'; }).length;
        sheetHasReview = true;
      }
    });
    return { id: t.manifest.id, examName: t.manifest.examName, createdAt: t.manifest.createdAt,
      updatedAt: t.manifest.updatedAt, fileCount: files.length, sheetCount: sheets,
      gradedCount: graded, reviewCount: review,
      stage: String((t.manifest.snapshot && t.manifest.snapshot.grading && t.manifest.snapshot.grading.stage) || ''),
      subject: String((t.manifest.snapshot && t.manifest.snapshot.grading && t.manifest.snapshot.grading.subject) || ''),
      imagesCleaned: !!t.manifest.imagesCleaned, sizeBytes: t.originals.length };
  }
  window.WenyanArchive = {
    available: true,
    getConfig: async function(){ return { ok: true, root: mock.root, ready: true }; },
    chooseRoot: async function(){ return { ok: true, root: mock.root }; },
    setRoot: async function(r){ mock.root = r; return { ok: true, root: r }; },
    listTasks: async function(){ return { ok: true, root: mock.root, tasks: Object.keys(mock.tasks).map(function(k){ return summary(mock.tasks[k]); }) }; },
    saveTask: async function(p){
      if (!mock.calls) mock.calls = [];
      mock.calls.push({ op:'save', id:p.manifest.id });
      var previous = mock.tasks[p.manifest.id];
      var batchIndex = Number(p.batchIndex) || 0;
      var totalBatches = Math.max(1, Number(p.totalBatches) || 1);
      if (batchIndex > 0 && (!previous || !previous.archiveBatch
        || previous.archiveBatch.nextIndex !== batchIndex || previous.archiveBatch.total !== totalBatches)) {
        return { ok: false, message: '归档批次不连续' };
      }
      var originals = batchIndex > 0 && previous ? previous.originals.slice() : [];
      var originalIndex = batchIndex > 0 && previous ? (previous.manifest.originalIndex || []).slice() : [];
      (p.originals || []).forEach(function(o){
        if (!originalIndex.some(function(x){ return x.name === o.name; })) {
          originalIndex.push({ name:o.name, ownerId:o.ownerId, role:o.role });
        }
        var copy = { ownerId: o.ownerId, role: o.role, name: o.name, bytes: o.bytes };
        var at = originals.findIndex(function(x){ return x.name === o.name; });
        if (at >= 0) originals[at] = copy; else originals.push(copy);
      });
      var manifest = JSON.parse(JSON.stringify(p.manifest));
      manifest.originalIndex = originalIndex;
      var done = batchIndex >= totalBatches - 1;
      if (!done) manifest.archiveBatch = { nextIndex: batchIndex + 1, total: totalBatches };
      else delete manifest.archiveBatch;
      mock.tasks[p.manifest.id] = {
        manifest: manifest,
        originals: originals,
        archiveBatch: manifest.archiveBatch || null
      };
      return { ok: true, taskId: p.manifest.id, done: done };
    },
    updateTask: async function(p){
      if (!mock.calls) mock.calls = [];
      mock.calls.push({ op:'update', id:p.taskId, stack:String(new Error('update trace').stack) });
      if (!mock.tasks[p.taskId]) return { ok: false, message: '任务不存在：' + p.taskId + '，已有：' + Object.keys(mock.tasks).join(',') };
      mock.tasks[p.taskId].manifest = JSON.parse(JSON.stringify(p.manifest));
      return { ok: true };
    },
    loadTask: async function(id){
      var t = mock.tasks[id];
      if (!t) return { ok: false, message: '任务不存在' };
      // 模拟真实磁盘：字节落盘只保留文件名，归属靠 manifest.originalIndex 回填。
      var diskOriginals = t.originals.map(function(o){ return { name: o.name, bytes: o.bytes }; });
      return { ok: true, manifest: JSON.parse(JSON.stringify(t.manifest)), originals: diskOriginals };
    },
    cleanOriginals: async function(id){
      var t = mock.tasks[id];
      if (!t) return { ok: false, message: '任务不存在' };
      t.originals = [];
      t.manifest.imagesCleaned = true;
      t.manifest.cleanedAt = Date.now();
      (t.manifest.files || []).forEach(function(f){ f.originalCleaned = true; });
      return { ok: true, trashed: true };
    },
    renameTaskGroup: async function(from, to){
      var ids = Object.keys(mock.tasks).filter(function(k){ return mock.tasks[k].manifest.examName === from; });
      if (!ids.length) return { ok: false, message: '考试不存在' };
      ids.forEach(function(k){ mock.tasks[k].manifest.examName = to; mock.tasks[k].manifest.updatedAt = Date.now(); });
      return { ok: true, to: to, renamed: ids.length };
    },
    deleteTaskGroup: async function(name){
      var ids = Object.keys(mock.tasks).filter(function(k){ return mock.tasks[k].manifest.examName === name; });
      ids.forEach(function(k){ delete mock.tasks[k]; });
      return { ok: true, deleted: ids.length, trashed: ids.length };
    },
    moveTask: async function(taskId, to){
      var t = mock.tasks[taskId];
      if (!t) return { ok: false, message: '任务不存在' };
      var from = t.manifest.examName;
      t.manifest.examName = to;
      t.manifest.updatedAt = Date.now();
      return { ok: true, taskId: taskId, from: from, to: to };
    },
    openFolder: async function(){ return { ok: true }; }
  };
})();`;

(async () => {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  const server = require('../server.js');
  const h = await server.start({ port: PORT, host: '127.0.0.1', quiet: true });
  const browser = await openBrowser();
  const cdp = await connectPage();
  const errors = [];
  cdp.ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg.method === 'Runtime.exceptionThrown') errors.push('EXCEPTION: ' + JSON.stringify(msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text));
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push('CONSOLE: ' + msg.params.entry.text);
  });
  let ok = true;
  const check = (name, pass, detail) => {
    console.log((pass ? '  ✓ ' : '  ✗ ') + name + (detail !== undefined ? ' → ' + JSON.stringify(detail) : ''));
    if (!pass) ok = false;
  };

  // 现场生成一份两页 PDF，用于验证桌面版同窗确认 PDF 归组。
  const pdfHtml = '<html><body style="font:20px sans-serif"><h1>归档 PDF 第1页</h1>' +
    '<div style="page-break-after:always"></div><h1>归档 PDF 第2页</h1></body></html>';
  await cdp.send('Page.navigate', { url: 'data:text/html;charset=utf-8,' + encodeURIComponent(pdfHtml) });
  await sleep(600);
  const pdfData = await cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: false });
  fs.writeFileSync(PDF_PATH, Buffer.from(pdfData.data, 'base64'));

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: MOCK_SOURCE });
  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await sleep(2500);

  const initial = JSON.parse(await cdp.eval(`JSON.stringify({
    root: document.querySelector('#archiveRootLabel').textContent,
    tasks: document.querySelectorAll('#taskGroups .exam-card').length,
    hasArchiveApi: !!window.WenyanArchive
  })`));
  check('桌面归档接口与工作目录已识别', initial.hasArchiveApi && initial.root.indexOf('mock-wenyan-archive') >= 0, initial);
  check('初始无任务', initial.tasks === 0);

  const imported = JSON.parse(await cdp.eval(`(async function(){
    const input = document.querySelector('#examNameInput');
    input.value = '高三5班12月月考';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 600;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 400, 600);
    ctx.fillStyle = '#111'; ctx.font = '20px sans-serif'; ctx.fillText('16（1）材料题作答', 30, 80);
    const blob = await new Promise(function(r){ canvas.toBlob(r, 'image/png'); });
    const file = new File([blob], '月考答题卡.png', { type: 'image/png' });
    const pending = addFiles([file]);
    for (let i = 0; i < 40 && document.querySelector('#importExamModal').hidden; i++) {
      await new Promise(function(r){ setTimeout(r, 50); });
    }
    const promptOpen = !document.querySelector('#importExamModal').hidden;
    const prefilled = document.querySelector('#importExamNameInput').value;
    const defaultChoice = document.querySelector('#importExamChoice').value;
    // 默认不预选旧考试：用户必须明确填名或选已有考试。
    if (prefilled === '') document.querySelector('#importExamNameInput').value = '高三5班12月月考';
    window.__pickImportScope('高中', '历史');
    const confirmEnabledAfterScope = !document.querySelector('#btnImportExamConfirm').disabled;
    document.querySelector('#btnImportExamConfirm').click();
    await pending;
    await new Promise(function(r){ setTimeout(r, 1200); });
    const tasks = Object.keys(window.__archiveMock.tasks);
    const firstTask = window.__archiveMock.tasks[tasks[0]] || { manifest: { files: [] }, originals: [] };
    return JSON.stringify({
      taskCount: tasks.length,
      id: tasks[0],
      examName: firstTask.manifest.examName,
      fileCount: firstTask.manifest.files.length,
      originals: firstTask.originals.length,
      hasDataUrl: !!(firstTask.manifest.files[0] && Object.prototype.hasOwnProperty.call(firstTask.manifest.files[0], 'dataUrl')),
      toast: (document.querySelector('.toast') || {}).textContent || '',
      stateFiles: state.files.length,
      saveError: window.__saveError || '',
      archiveCalls: window.__archiveMock.calls || [],
      groupNames: Array.from(document.querySelectorAll('#taskGroups .exam-card-head h4')).map(function(e){ return e.textContent; }),
      rowCount: document.querySelectorAll('#taskGroups .exam-card').length,
      promptOpen: promptOpen,
      prefilled: prefilled,
      defaultChoice: defaultChoice,
      confirmEnabledAfterScope: confirmEnabledAfterScope,
      pdfGroupHidden: document.querySelector('#importExamPdfGroup').hidden,
      lastExamName: state.archive.lastExamName
    });
  })()`));
  check('导入前弹出确认且不预选旧考试', imported.promptOpen === true && imported.prefilled === ''
    && imported.defaultChoice === '__new_exam__', imported);
  check('图片导入时同窗里的 PDF 归组区保持隐藏', imported.pdfGroupHidden === true, imported.pdfGroupHidden);
  check('新建考试选完学段与学科后「确认导入」才可用', imported.confirmEnabledAfterScope === true, imported);
  check('每次导入创建独立任务并保存原图', imported.taskCount === 1 && imported.fileCount === 1 && imported.originals === 1, imported);
  check('导入后考试名称默认值同步为实际使用值', imported.lastExamName === '高三5班12月月考', imported.lastExamName);
  check('任务按考试名称分组显示', imported.groupNames.indexOf('高三5班12月月考') >= 0 && imported.rowCount === 1, imported.groupNames);
  check('快照不保存压缩图 dataUrl', imported.hasDataUrl === false);
  const detail = JSON.parse(await cdp.eval(`(function(){
    const card = document.querySelector('#taskGroups .exam-card');
    if (card) card.click();
    return JSON.stringify({
      modalOpen: !document.querySelector('#taskGroupModal').hidden,
      title: document.querySelector('#taskGroupModalTitle').textContent,
      rows: document.querySelectorAll('#taskGroupModalBody .task-row').length
    });
  })()`));
  check('点击考试卡片打开中央弹窗显示每次导入任务', detail.modalOpen && detail.title === '高三5班12月月考' && detail.rows === 1, detail);
  // 用较矮视口复现用户截图中的压缩场景，并关掉详情弹窗只检查卡片网格本身。
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 520, deviceScaleFactor: 1, mobile: false });
  await cdp.eval(`if (typeof closeTaskGroupModal === 'function') closeTaskGroupModal(); switchModule('intake'); const t = document.querySelector('#intakeTabs .tab[data-tab="gallery"]'); if (t) t.click();`);
  await sleep(400);
  const layout = JSON.parse(await cdp.eval(`(function(){
    const box = document.querySelector('#taskGroups');
    const card = box && box.querySelector('.exam-card');
    if (!box || !card) return JSON.stringify({ ok: false });
    const b = box.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    const s = getComputedStyle(box);
    return JSON.stringify({
      ok: true,
      boxH: Math.round(b.height),
      cardH: Math.round(c.height),
      cardBottom: Math.round(c.bottom),
      boxBottom: Math.round(b.bottom),
      flexShrink: s.flexShrink,
      clipped: c.bottom > b.bottom - 4,
      scrolls: box.scrollHeight > box.clientHeight + 2
    });
  })()`));
  check('矮窗口下考试卡片下部不被裁切', layout.ok && !layout.clipped && !layout.scrolls && layout.boxH >= 120 && layout.flexShrink === '0', layout);
  const shotDir = process.env.SHOT_DIR || path.join(__dirname, '.ui-shots');
  fs.mkdirSync(shotDir, { recursive: true });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(shotDir, 'task-archive.png'), Buffer.from(shot.data, 'base64'));
  await cdp.send('Emulation.clearDeviceMetricsOverride');

  const savedResult = JSON.parse(await cdp.eval(`(async function(){
    const id = Object.keys(window.__archiveMock.tasks)[0];
    state.files[0].result = {
      results: [{ qid: '16（1）', score: 5, points: 10, status: 'correct', studentAnswer: '材料一要点' }],
      counts: { total: 1, correct: 1, wrong: 0, review: 0 }
    };
    saveSettings();
    await flushArchiveSave();
    const m = window.__archiveMock.tasks[id].manifest;
    return JSON.stringify({ score: m.files[0].result.results[0].score, answer: m.files[0].result.results[0].studentAnswer });
  })()`));
  check('评分结果随任务快照保存', savedResult.score === 5 && savedResult.answer === '材料一要点', savedResult);

  const privateData = JSON.parse(await cdp.eval(`(async function(){
    const id = Object.keys(window.__archiveMock.tasks)[0];
    state.grading.questions = [{ id: '16', type: 'essay', points: 10, standard: '参考答案', rubric: { text: '评分细则' } }];
    state.grading.materials = { '16': '材料一' };
    state.reference.sourceText = '参考答案原文';
    state.reference.items = [{ qid: '16', standard: '要点', rubric: '细则' }];
    // 两块不同选项数的机读区，验证快照保存与恢复都不丢每块设置。
    state.omr.regions = [
      { id:'R1', page:1, part:1, x:0.1, y:0.1, w:0.8, h:0.4, questionCount:3, columns:1, optionCount:4, locatedBoxes:null },
      { id:'R2', page:1, part:2, x:0.1, y:0.5, w:0.8, h:0.4, questionCount:2, columns:2, optionCount:8, locatedBoxes:null }
    ];
    state.omr.grid = Object.assign({}, state.omr.regions[0]);
    saveSettings();
    await flushArchiveSave();
    const snap = window.__archiveMock.tasks[id].manifest.snapshot;
    const saved = { q: snap.grading.questions.length, material: snap.grading.materials['16'], ref: snap.reference.sourceText, refItems: snap.reference.items.length,
      omrOpts: (snap.omr.regions||[]).map(function(r){ return r.optionCount; }).join(',') };
    resetTaskScopedData();
    const cleared = { q: state.grading.questions.length, material: Object.keys(state.grading.materials).length, ref: state.reference.sourceText, refItems: state.reference.items.length, omrRegions: state.omr.regions.length, task: !!state.currentTask };
    await loadArchivedTask(id);
    const restoredData = { q: state.grading.questions.length, material: state.grading.materials['16'], ref: state.reference.sourceText, refItems: state.reference.items.length,
      omrOpts: state.omr.regions.map(function(r){ return r.optionCount; }).join(','),
      omrCounts: state.omr.regions.map(function(r){ return r.questionCount; }).join(',') };
    return JSON.stringify({ saved: saved, cleared: cleared, restored: restoredData });
  })()`));
  check('题目/材料/参考答案细则随任务快照保存', privateData.saved.q === 1 && privateData.saved.material === '材料一' && privateData.saved.ref === '参考答案原文' && privateData.saved.refItems === 1, privateData.saved);
  check('新导入清空任务私有数据', privateData.cleared.q === 0 && privateData.cleared.material === 0 && privateData.cleared.ref === '' && privateData.cleared.refItems === 0 && privateData.cleared.omrRegions === 0 && privateData.cleared.task === false, privateData.cleared);
  check('继续任务恢复题目与参考答案', privateData.restored.q === 1 && privateData.restored.material === '材料一' && privateData.restored.ref === '参考答案原文' && privateData.restored.refItems === 1, privateData.restored);
  check('机读每块选项数随快照保存并在恢复后不丢', privateData.saved.omrOpts === '4,8'
    && privateData.restored.omrOpts === '4,8' && privateData.restored.omrCounts === '3,2', privateData);

  const restored = JSON.parse(await cdp.eval(`(async function(){
    const id = Object.keys(window.__archiveMock.tasks)[0];
    state.currentTask = null;
    state.files = [];
    state.activeFileId = null;
    await loadArchivedTask(id);
    return JSON.stringify({
      files: state.files.length,
      hasSource: !!state.files[0].sourceFile,
      hasDataUrl: !!state.files[0].dataUrl,
      score: state.files[0].result && state.files[0].result.results[0].score,
      examName: state.currentTask && state.currentTask.examName
    });
  })()`));
  check('重开后可从归档恢复原图元数据与成绩（图片按需解码）',
    restored.files === 1 && restored.hasSource && !restored.hasDataUrl && restored.score === 5, restored);
  check('恢复后任务考试名称正确', restored.examName === '高三5班12月月考', restored.examName);

  const cleaned = JSON.parse(await cdp.eval(`(async function(){
    openTaskGroupDetail('高三5班12月月考');
    const id = Object.keys(window.__archiveMock.tasks)[0];
    const prev = window.confirm;
    window.confirm = function(){ return true; };
    const btn = document.querySelector('#taskGroupModalBody button[data-action="clean"]');
    if (btn) btn.click();
    await new Promise(function(r){ setTimeout(r, 600); });
    window.confirm = prev;
    openTaskGroupDetail('高三5班12月月考');
    const t = window.__archiveMock.tasks[id];
    return JSON.stringify({
      originals: t.originals.length,
      imagesCleaned: t.manifest.imagesCleaned,
      score: t.manifest.files[0].result.results[0].score,
      badge: (document.querySelector('#taskGroupModalBody .badge.cleaned') || {}).textContent || '',
      continueDisabled: !!(document.querySelector('#taskGroupModalBody button[data-action="continue"]') || {}).disabled,
      stateClean: state.archive.tasks.map(function(t){ return t.imagesCleaned; }),
      modalDataset: document.querySelector('#taskGroupModal').dataset.exam || '',
      modalHidden: document.querySelector('#taskGroupModal').hidden
    });
  })()`));
  check('清理只删原图，成绩仍保留', cleaned.originals === 0 && cleaned.imagesCleaned === true && cleaned.score === 5, cleaned);
  check('清理后显示仅保留成绩且不可继续', cleaned.badge === '仅保留成绩' && cleaned.continueDisabled === true, cleaned);

  const renamed = JSON.parse(await cdp.eval(`(async function(){
    closeTaskGroupModal();
    const btn = document.querySelector('#taskGroups button[data-action="rename-group"]');
    if (btn) btn.click();
    await new Promise(function(r){ setTimeout(r, 100); });
    const opened = !document.querySelector('#taskGroupRenameModal').hidden;
    const oldValue = document.querySelector('#taskGroupRenameInput').value;
    document.querySelector('#taskGroupRenameInput').value = '高三5班12月月考（已改名）';
    document.querySelector('#btnTaskGroupRenameConfirm').click();
    await new Promise(function(r){ setTimeout(r, 500); });
    return JSON.stringify({
      opened: opened,
      oldValue: oldValue,
      names: Array.from(document.querySelectorAll('#taskGroups .exam-card-head h4')).map(function(e){ return e.textContent; }),
      current: state.currentTask && state.currentTask.examName,
      mockExam: Object.keys(window.__archiveMock.tasks).map(function(k){ return window.__archiveMock.tasks[k].manifest.examName; }),
      toast: (document.querySelector('.toast') || {}).textContent || ''
    });
  })()`));
  check('整组改名同步卡片、当前任务与归档记录', renamed.opened && renamed.oldValue === '高三5班12月月考'
    && renamed.names[0] === '高三5班12月月考（已改名）' && renamed.current === '高三5班12月月考（已改名）'
    && renamed.mockExam[0] === '高三5班12月月考（已改名）', renamed);

  const deleted = JSON.parse(await cdp.eval(`(async function(){
    const name = document.querySelector('#taskGroups .exam-card-head h4').textContent;
    const btn = document.querySelector('#taskGroups button[data-action="delete-group"]');
    if (btn) btn.click();
    await new Promise(function(r){ setTimeout(r, 100); });
    const warning = document.querySelector('#taskGroupDeleteWarning').textContent;
    const confirmBtn = document.querySelector('#btnTaskGroupDeleteConfirm');
    const input = document.querySelector('#taskGroupDeleteInput');
    input.value = '名称不一致'; input.dispatchEvent(new Event('input', { bubbles: true }));
    const disabledWrong = confirmBtn.disabled;
    input.value = name; input.dispatchEvent(new Event('input', { bubbles: true }));
    const disabledRight = confirmBtn.disabled;
    confirmBtn.click();
    await new Promise(function(r){ setTimeout(r, 600); });
    return JSON.stringify({
      warning: warning, disabledWrong: disabledWrong, disabledRight: disabledRight,
      cards: document.querySelectorAll('#taskGroups .exam-card').length,
      tasks: Object.keys(window.__archiveMock.tasks).length,
      current: state.currentTask, files: state.files.length,
      modalClosed: document.querySelector('#taskGroupDeleteModal').hidden,
      toast: (document.querySelector('.toast') || {}).textContent || ''
    });
  })()`));
  check('整组删除需输入名称二次确认', deleted.warning.indexOf('成绩数据') >= 0 && deleted.disabledWrong === true && deleted.disabledRight === false, deleted);
  check('整组删除后卡片、任务与当前成绩状态清空', deleted.cards === 0 && deleted.tasks === 0 && deleted.current === null && deleted.files === 0 && deleted.modalClosed, deleted);

  // 回归：输入框里已有新名称但未触发 change 时，第二次导入必须按确认框的新名字建档，
  // 不能再被上一次的 lastExamName 覆盖回旧考试。
  const freshImport = JSON.parse(await cdp.eval(`(async function(){
    const input = document.querySelector('#examNameInput');
    input.value = '高三历史11.30周练';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 600;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 400, 600);
    const blob = await new Promise(function(r){ canvas.toBlob(r, 'image/png'); });
    const file = new File([blob], '新考试答题卡.png', { type: 'image/png' });
    const pending = addFiles([file]);
    for (let i = 0; i < 40 && document.querySelector('#importExamModal').hidden; i++) {
      await new Promise(function(r){ setTimeout(r, 50); });
    }
    const modalOpen = !document.querySelector('#importExamModal').hidden;
    const prefilled = document.querySelector('#importExamNameInput').value;
    const choice = document.querySelector('#importExamChoice');
    choice.value = '__new_exam__';
    choice.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#importExamNameInput').value = '高三历史12.02周练';
    window.__pickImportScope('高中', '历史');
    document.querySelector('#btnImportExamConfirm').click();
    await pending;
    await new Promise(function(r){ setTimeout(r, 800); });
    return JSON.stringify({
      modalOpen: modalOpen,
      prefilled: prefilled,
      names: Array.from(document.querySelectorAll('#taskGroups .exam-card-head h4')).map(function(e){ return e.textContent; }),
      current: state.currentTask && state.currentTask.examName,
      last: state.archive.lastExamName,
      taskCount: Object.keys(window.__archiveMock.tasks).length
    });
  })()`));
  check('第二次导入可在确认框中新建独立考试', freshImport.modalOpen === true && freshImport.prefilled === ''
    && freshImport.names.indexOf('高三历史12.02周练') >= 0 && freshImport.current === '高三历史12.02周练'
    && freshImport.last === '高三历史12.02周练' && freshImport.taskCount === 1, freshImport);

  // 桌面版：PDF 归组与考试归属在同一确认窗；弹窗选 N=3 不应改写侧栏默认。
  await cdp.eval(`(function(){
    state.pdfPageMode = 'separate'; state.pdfPagesPerSheet = 2;
    saveSettings(); renderPdfPageModeAvailability();
    return true;
  })()`);
  // 等上一次导入的任务真正落盘再做下一次：原来只定值等 800ms，烘焙慢一点就会偶发少一个任务。
  for (let i = 0; i < 300; i++) {
    const settled = JSON.parse(await cdp.eval('(async function(){ return JSON.stringify(Object.keys(window.__archiveMock.tasks).length); })()'));
    if (settled >= 1) break;
    await sleep(200);
  }
  const pdfDoc = await cdp.send('DOM.getDocument');
  const pdfInput = await cdp.send('DOM.querySelector', { nodeId: pdfDoc.root.nodeId, selector: '#fileInput' });
  await cdp.send('DOM.setFileInputFiles', { nodeId: pdfInput.nodeId, files: [PDF_PATH] });
  await cdp.eval('document.getElementById("fileInput").dispatchEvent(new Event("change", { bubbles: true }))');
  const desktopPdf = JSON.parse(await cdp.eval(`(async function(){
    for (let i = 0; i < 60 && document.querySelector('#importExamModal').hidden; i++) {
      await new Promise(function(r){ setTimeout(r, 50); });
    }
    const modal = document.querySelector('#importExamModal');
    const group = document.querySelector('#importExamPdfGroup');
    const groupVisible = !group.hidden;
    const prefilledMode = (modal.querySelector('input[name="importPdfPageMode"]:checked') || {}).value;
    const defaultMode = state.pdfPageMode;
    const chunk = modal.querySelector('input[name="importPdfPageMode"][value="chunk"]');
    if (chunk) chunk.checked = true;
    const pages = modal.querySelector('#importPdfPagesPerSheet');
    if (pages) { pages.value = '3'; pages.dispatchEvent(new Event('change', { bubbles: true })); }
    document.querySelector('#importExamNameInput').value = '高三历史12.02周练';
    window.__pickImportScope('高中', '历史');
    document.querySelector('#btnImportExamConfirm').click();
    for (let i = 0; i < 80 && state.files.length < 2; i++) {
      await new Promise(function(r){ setTimeout(r, 50); });
    }
    // 卡片份数与 taskCount 都依赖归档落盘，等到第二个任务出现再读，别用定值等待碰运气。
    for (let i = 0; i < 300 && Object.keys(window.__archiveMock.tasks).length < 2; i++) {
      await new Promise(function(r){ setTimeout(r, 200); });
    }
    await new Promise(function(r){ setTimeout(r, 600); });
    const saved = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}');
    const current = state.currentTask && state.currentTask.examName;
    if (current && typeof openTaskGroupDetail === 'function') openTaskGroupDetail(current);
    return JSON.stringify({
      groupVisible: groupVisible,
      locked: state.scopeLocked,
      readoutShown: !document.querySelector('#scopeReadout').hidden,
      readoutText: document.querySelector('#scopeReadoutText').textContent,
      stageFieldHidden: document.querySelector('#cfgStageField').hidden,
      unlockHidden: document.querySelector('#btnUnlockScope').hidden,
      prefilledMode: prefilledMode,
      defaultMode: defaultMode,
      files: state.files.length,
      cont: state.files.map(function(f){ return !!f.continuation; }),
      modeAfter: state.pdfPageMode,
      perAfter: state.pdfPagesPerSheet,
      savedMode: saved.pdfPageMode,
      savedPer: saved.pdfPagesPerSheet,
      taskCount: Object.keys(window.__archiveMock.tasks).length,
      current: current,
      cardMeta: (document.querySelector('#taskGroups .exam-card-meta') || {}).textContent || '',
      rowMetas: Array.from(document.querySelectorAll('#taskGroupModalBody .task-meta')).map(function(e){ return e.textContent; })
    });
  })()`));
  check('桌面版同窗显示 PDF 归组且继承侧栏默认值',
    desktopPdf.groupVisible === true && desktopPdf.prefilledMode === 'separate' && desktopPdf.defaultMode === 'separate', desktopPdf);
  check('桌面版确认窗选每 3 页并入一份，侧栏默认与 localStorage 不变',
    desktopPdf.files === 2 && desktopPdf.cont.join(',') === 'false,true'
      && desktopPdf.modeAfter === 'separate' && desktopPdf.perAfter === 2
      && desktopPdf.savedMode === 'separate' && desktopPdf.savedPer === 2
      && desktopPdf.taskCount === 2, desktopPdf);
  check('归档卡片按合并后的份数显示，而不是 PDF 页数',
    desktopPdf.cardMeta.indexOf('2 份答题卡') >= 0
      && desktopPdf.rowMetas.length === 2
      && desktopPdf.rowMetas.every(function(s){ return s.indexOf('1 份 ·') >= 0; }), desktopPdf);
  check('导入后原位置改为只读一行，下拉隐藏、解锁入口可见',
    desktopPdf.locked === true && desktopPdf.readoutShown === true
      && desktopPdf.readoutText === '高中 · 历史' && desktopPdf.stageFieldHidden === true
      && desktopPdf.unlockHidden === false, desktopPdf);

  // 软锁三步：弹确认 → 取消仍锁定 → 确认进入编辑 → 改完点「完成修改」重新锁定。
  const unlockFlow = JSON.parse(await cdp.eval(`(async function(){
    document.querySelector('#btnUnlockScope').click();
    await new Promise(function(r){ setTimeout(r, 150); });
    const cardOpen = !document.querySelector('#confirmCardMask').hidden;
    document.querySelector('#confirmCardCancel').click();
    await new Promise(function(r){ setTimeout(r, 150); });
    const stillLocked = state.scopeEditing === false && document.querySelector('#cfgStageField').hidden;
    document.querySelector('#btnUnlockScope').click();
    await new Promise(function(r){ setTimeout(r, 150); });
    document.querySelector('#confirmCardOk').click();
    await new Promise(function(r){ setTimeout(r, 150); });
    const editing = state.scopeEditing === true && !document.querySelector('#cfgStageField').hidden;
    var g = document.querySelector('#cfgStage'); g.value = '初中'; g.dispatchEvent(new Event('change'));
    await new Promise(function(r){ setTimeout(r, 80); });
    document.querySelector('#btnFinishScopeEdit').click();
    await new Promise(function(r){ setTimeout(r, 150); });
    return JSON.stringify({
      cardOpen: cardOpen, stillLocked: stillLocked, editing: editing,
      relocked: state.scopeEditing === false && document.querySelector('#cfgStageField').hidden,
      text: document.querySelector('#scopeReadoutText').textContent,
      gradingStage: state.grading.stage
    });
  })()`));
  check('解锁修改：取消保持锁定，确认后进入编辑，完成修改重新锁定',
    unlockFlow.cardOpen === true && unlockFlow.stillLocked === true && unlockFlow.editing === true
      && unlockFlow.relocked === true && unlockFlow.text === '初中 · 历史'
      && unlockFlow.gradingStage === '初中', unlockFlow);

  // 回归：把归错考试的单次导入移到另一场考试，卡片与归档记录同步迁移。
  const moved = JSON.parse(await cdp.eval(`(async function(){
    const tasksBefore = Object.keys(window.__archiveMock.tasks);
    const groupName = window.__archiveMock.tasks[tasksBefore[0]].manifest.examName;
    if (typeof openTaskGroupDetail === 'function') openTaskGroupDetail(groupName);
    await new Promise(function(r){ setTimeout(r, 120); });
    const moveBtn = document.querySelector('#taskGroupModalBody button[data-action="move-task"]');
    if (!moveBtn) return JSON.stringify({ error: 'no move button' });
    const taskId = moveBtn.dataset.id;
    const from = window.__archiveMock.tasks[taskId].manifest.examName;
    moveBtn.click();
    await new Promise(function(r){ setTimeout(r, 120); });
    const modalOpen = !document.querySelector('#taskMoveModal').hidden;
    const summary = document.querySelector('#taskMoveSummary').textContent;
    document.querySelector('#taskMoveNameInput').value = '归档迁徙考试';
    document.querySelector('#btnTaskMoveConfirm').click();
    await new Promise(function(r){ setTimeout(r, 700); });
    return JSON.stringify({
      modalOpen: modalOpen,
      summary: summary,
      from: from,
      to: window.__archiveMock.tasks[taskId] && window.__archiveMock.tasks[taskId].manifest.examName,
      groupNames: Array.from(document.querySelectorAll('#taskGroups .exam-card-head h4')).map(function(e){ return e.textContent; }),
      modalClosed: document.querySelector('#taskMoveModal').hidden,
      detailClosed: document.querySelector('#taskGroupModal').hidden
    });
  })()`));
  check('可把单次导入移到另一场考试并同步卡片与档案',
    moved.modalOpen === true && moved.summary.indexOf(moved.from) >= 0
      && moved.to === '归档迁徙考试' && moved.groupNames.indexOf('归档迁徙考试') >= 0
      && moved.modalClosed === true && moved.detailClosed === true, moved);

  console.log('\n页面错误:', errors.length ? errors : '无');
  if (errors.length) ok = false;
  if (!ok) {
    console.log('导入提示:', await cdp.eval('(document.querySelector(".toast") || {}).textContent || ""'));
    console.log('导入状态:', await cdp.eval('JSON.stringify({files: state.files.length, tasks: Object.keys(window.__archiveMock.tasks), current: state.currentTask, busy: Array.from(busyTasks.values())})'));
  }
  cdp.close();
  await new Promise((r) => { browser.kill(); setTimeout(r, 500); });
  await server.stop();
  try { fs.rmSync(PDF_PATH, { force: true }); } catch (_) {}
  console.log(ok ? '\n✅ 通过：任务归档、按考试名称分组、恢复与只清原图均正常' : '\n❌ 失败：存在不符合预期的项');
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  console.error('验证异常:', e);
  process.exit(2);
});
