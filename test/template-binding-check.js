'use strict';

/**
 * 元数据优先 + 模板绑定端到端验证：
 *   RUN_TEST=template-binding-check.js node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 套用到全部覆盖未加载 PDF 占位页，且不会额外解码图片；
 *   2) 套用时锁定任务级模板快照，之后切换当前模板不改变已绑定任务；
 *   3) 本卡单独标注仍优先于绑定模板；
 *   4) 绑定随任务快照归档，并可在恢复后按任务找回。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9362);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5220/';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    require('http').get(url, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => { try { resolve(JSON.parse(t)); } catch (e) { reject(e); } });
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
        msg.error ? reject(new Error(msg.error.message || JSON.stringify(msg.error))) : resolve(msg.result);
      }
    };
    return c;
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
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
let pass = 0;
let fail = 0;
function chk(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  if (!page) throw new Error('未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 60; i++) {
    if (await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined' && typeof buildAllGroups === 'function'`)) break;
    await sleep(250);
  }

  console.log('① 一份已加载卡 + 两份未加载 PDF 占位页');
  await cdp.eval(`(function () {
    localStorage.clear();
    state.currentTask = { id: 'T_BIND_TEST', examName: '绑定测试', createdAt: Date.now(), updatedAt: Date.now() };
    state.taskSnapshotReady = true;
    state.annotate.byGroup = {};
    state.annotate.templateBinding = null;
    state.annotate.templateBindings = {};
    state.annotate.templateId = 'tplA';
    state.templates = [
      { id: 'tplA', name: '模板A', createdAt: '', thumb: '', regions: [
        { qid: 'A1', page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        { qid: 'A2', page: 2, x: 0.2, y: 0.2, w: 0.2, h: 0.2 }
      ] },
      { id: 'tplB', name: '模板B', createdAt: '', thumb: '', regions: [
        { qid: 'B1', page: 1, x: 0.5, y: 0.5, w: 0.2, h: 0.2 }
      ] }
    ];
    var PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    state.files = [
      { id: 'g1', name: '已加载.png', dataUrl: PNG, width: 600, height: 900, status: 'done', continuation: false },
      { id: 'g2', name: '未加载第1页.pdf', dataUrl: '', width: 0, height: 0, status: 'pending', continuation: false,
        _pdfRef: { docKey: 'pdf-x', pageNo: 1, baseName: 'x_1' } },
      { id: 'g3', name: '未加载第2页.pdf', dataUrl: '', width: 0, height: 0, status: 'pending', continuation: true,
        _pdfRef: { docKey: 'pdf-x', pageNo: 2, baseName: 'x_2' } }
    ];
    state.activeFileId = 'g1';
    window.__decodeCalls = 0;
    window.__realProcessImage = window.processImage;
    window.processImage = function () { window.__decodeCalls++; return window.__realProcessImage.apply(this, arguments); };
    window.__sched = 0;
    window.scheduleArchiveSave = function () { window.__sched++; };
    renderAnnotate();
    renderSheetList();
    return true;
  })()`);

  const before = JSON.parse(await cdp.eval(`JSON.stringify({
    all: buildAllGroups().length,
    loaded: buildGroups().length,
    placeholderFiles: buildAllGroups().reduce(function (n, g) {
      return n + g.files.filter(function (f) { return !f.dataUrl && !f.sourceFile && !!f._pdfRef; }).length;
    }, 0),
    hintHidden: document.getElementById('annoBindHint').hidden,
    cardsHint: document.getElementById('cardsHint').textContent
  })`));
  chk(before.all === 2 && before.placeholderFiles === 2, '全体逻辑卡枚举包含 2 份未加载 PDF 页');
  chk(before.loaded === 1, '已加载口径仍只返回 1 份，绘图不会被迫全量解码');
  chk(before.cardsHint.indexOf('2 份答题卡') >= 0, '答题卡份数提示按全体逻辑卡统计');
  chk(before.hintHidden === true, '未绑定时不显示模板绑定提示');

  console.log('② 套用到全部：覆盖占位页、锁定模板、不解码');
  const applied = JSON.parse(await cdp.eval(`(function () {
    document.getElementById('btnAnnoApplyAll').click();
    var gs = buildAllGroups();
    return JSON.stringify({
      byGroupKeys: gs.map(function (g) { return !!state.annotate.byGroup[annoKeyOf(g)]; }),
      binding: state.annotate.templateBinding && {
        templateId: state.annotate.templateBinding.templateId,
        name: state.annotate.templateBinding.name,
        regions: state.annotate.templateBinding.regions.length
      },
      stored: state.annotate.templateBindings.T_BIND_TEST && state.annotate.templateBindings.T_BIND_TEST.templateId,
      local: JSON.parse(localStorage.getItem('answer-sheet-grader.anno-template-binding.v1') || '{}').T_BIND_TEST && 'yes',
      scheduled: window.__sched,
      decodeCalls: window.__decodeCalls,
      hint: document.getElementById('annoBindHint').textContent,
      hintHidden: document.getElementById('annoBindHint').hidden,
      activeTpl: ((document.querySelector('.anno-tpl.active') || {}).textContent) || ''
    });
  })()`));
  chk(applied.byGroupKeys.length === 2 && applied.byGroupKeys.every(Boolean), '套用到全部写入全部 2 份逻辑卡的标注（含未加载页）');
  chk(applied.binding && applied.binding.templateId === 'tplA' && applied.binding.regions === 2, '套用时锁定模板A快照');
  chk(applied.stored === 'tplA' && applied.local === 'yes', '绑定同时持久化到内存索引与 localStorage');
  chk(applied.scheduled >= 1, '绑定后触发任务归档写回');
  chk(applied.decodeCalls === 0, '套用模板未触发任何图片解码');
  chk(applied.hintHidden === true && applied.hint === '',
    '1.7.1：常态「已绑定模板」提示条不再常驻显示，整行位置释放');
  chk(applied.activeTpl.indexOf('模板A') >= 0, '绑定关系改由模板列表的高亮行呈现');

  console.log('③ 切换当前模板不改变已绑定任务；本卡单独标注仍优先');
  const switched = JSON.parse(await cdp.eval(`(function () {
    state.annotate.templateId = 'tplB';
    var gs = buildAllGroups();
    delete state.annotate.byGroup[annoKeyOf(gs[1])];
    var boundQids = regionsForGroup(gs[1]).map(function (r) { return r.qid; });
    state.annotate.byGroup[annoKeyOf(gs[0])] = { 1: [{ id: 'own', qid: 'OWN1', page: 1, x: 0.1, y: 0.1, w: 0.1, h: 0.1 }] };
    var ownQids = regionsForGroup(gs[0]).map(function (r) { return r.qid; });
    renderAnnotate();
    return JSON.stringify({
      boundQids: boundQids,
      ownQids: ownQids,
      hint: document.getElementById('annoBindHint').textContent,
      hintHidden: document.getElementById('annoBindHint').hidden
    });
  })()`));
  chk(switched.boundQids.join(',') === 'A1,A2', '未单独标注的卡仍使用绑定的模板A，而非当前模板B');
  chk(switched.ownQids.join(',') === 'OWN1', '本卡单独标注优先于绑定模板');
  console.log('  绑定提示:', switched.hint);
  chk(switched.hintHidden === false, '下拉选中的模板与已绑定的不一致时，警告必须出现');
  chk(switched.hint.indexOf('模板B') >= 0 && switched.hint.indexOf('不会改变本任务') >= 0,
    '切换模板后明确提示不会影响已绑定任务');

  console.log('④ 任务快照归档与恢复');
  const archived = JSON.parse(await cdp.eval(`(function () {
    var m = window.TaskArchive.buildManifest(state, {
      id: 'T_BIND_TEST', examName: '绑定测试', createdAt: Date.now(), updatedAt: Date.now()
    });
    var b = m.snapshot.annotate.templateBinding;
    applyArchivedSnapshot({ snapshot: { annotate: {
      byGroup: {}, activeQid: '', templateId: 'tplB', templateBinding: b
    } } });
    state.currentTask = { id: 'T_RESTORE', examName: '绑定测试' };
    if (state.annotate.templateBinding && state.annotate.templateBindings) {
      state.annotate.templateBindings[state.currentTask.id] = state.annotate.templateBinding;
    }
    saveAnnotations();
    loadAnnotations();
    state.annotate.templateBinding = null;
    var restored = currentTemplateBinding();
    state.annotate.byGroup = {};
    state.annotate.templateId = 'tplB';
    var qids = regionsForGroup(buildAllGroups()[1]).map(function (r) { return r.qid; });
    return JSON.stringify({
      archivedId: b && b.templateId,
      restoredId: restored && restored.templateId,
      qids: qids
    });
  })()`));
  chk(archived.archivedId === 'tplA', '模板绑定随任务快照写入 manifest');
  chk(archived.restoredId === 'tplA', '恢复后按任务找回模板绑定');
  chk(archived.qids.join(',') === 'A1,A2', '恢复后即使当前模板是B，仍按绑定模板A取区域');

  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项\n');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
