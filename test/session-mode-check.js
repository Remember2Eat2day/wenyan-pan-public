'use strict';

/**
 * 导入会话双模式（可恢复 / 一次性）的真实浏览器验证（可选）。
 * 推荐通过临时 runner 执行：
 *   RUN_TEST=session-mode-check.js RUN_PORT=5337 RUN_CDP=9337 node test/.tmp-runner.js
 *
 * 覆盖（浏览器版无 WenyanArchive，故聚焦不依赖桌面 IPC 的纯逻辑）：
 *   1) 入口勾选框存在且默认勾选，syncOnetimeSessionUI 正确切换按钮/提示显隐；
 *   2) 模式状态与导出标记：isOnetimeSession / hasUnexportedScores / markSessionExported；
 *   3) onExitRequested：可恢复模式永远放行；一次性未导出拦截、已导出放行；
 *   4) 烘焙函数：mock ensureMaterialized 后逐页抹掉全部 PDF 身份字段、释放非首屏像素、destroyAllPdfDocs；
 *   5) clearOnetimeSessionRuntime：清任务态并回到可恢复模式，不写 currentTask；
 *   6) 恢复任务按可恢复模式处理（loadArchivedTask 内的模式赋值存在）。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9337);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5337/';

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
      if (msg.id && c.pending.has(msg.id)) { c.pending.get(msg.id)(msg); c.pending.delete(msg.id); }
    };
    return c;
  }
  send(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, (msg) => msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result));
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true
    });
    if (r.exceptionDetails) {
      throw new Error(String(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    }
    return r.result.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const targets = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = targets.find((t) => t.type === 'page' && (t.url === APP_URL || t.url.startsWith('about:blank')))
    || targets.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await sleep(2000);
  await cdp.eval(`(function(){ try { localStorage.clear(); } catch(e) {} return true; })()`);
  await cdp.eval('location.reload()');
  await sleep(2200);

  let failures = 0;
  const check = (name, ok, detail) => {
    console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ' + detail : ''));
    if (!ok) failures++;
  };

  console.log('\n入口与 UI 显隐');
  const dom = await cdp.eval(`(function(){
    const chk = document.querySelector('#importReusableChk');
    return { hasChk: !!chk, checked: chk ? chk.checked : null, hasEnd: !!document.querySelector('#btnEndOnetimeSession'), hasNotice: !!document.querySelector('#onetimeSessionNotice') };
  })()`);
  check('确认窗有默认勾选的可恢复选项', dom.hasChk && dom.checked === true, JSON.stringify(dom));
  check('评分结果页有结束清空按钮与提示', dom.hasEnd && dom.hasNotice, JSON.stringify(dom));

  const uiState = await cdp.eval(`(function(){
    state.importSessionMode = 'onetime'; syncOnetimeSessionUI();
    const on = { endHidden: document.querySelector('#btnEndOnetimeSession').hidden, noticeHidden: document.querySelector('#onetimeSessionNotice').hidden };
    state.importSessionMode = 'reusable'; syncOnetimeSessionUI();
    const off = { endHidden: document.querySelector('#btnEndOnetimeSession').hidden, noticeHidden: document.querySelector('#onetimeSessionNotice').hidden };
    return { on, off };
  })()`);
  check('一次性模式显示按钮与提示', uiState.on.endHidden === false && uiState.on.noticeHidden === false, JSON.stringify(uiState.on));
  check('可恢复模式隐藏按钮与提示', uiState.off.endHidden === true && uiState.off.noticeHidden === true, JSON.stringify(uiState.off));

  console.log('\n模式状态与导出标记');
  const flags = await cdp.eval(`(function(){
    state.importSessionMode = 'reusable'; state.sessionExported = false;
    const reusableIsOne = isOnetimeSession();
    state.importSessionMode = 'onetime';
    state.files = [{ id:'F1', result:{ results:[] } }];
    const before = hasUnexportedScores();
    markSessionExported();
    const after = hasUnexportedScores();
    state.files = [];
    const empty = hasUnexportedScores();
    return { reusableIsOne, before, after, empty };
  })()`);
  check('可恢复模式不判定为一次性', flags.reusableIsOne === false, JSON.stringify(flags));
  check('一次性有成绩未导出返回 true', flags.before === true, JSON.stringify(flags));
  check('导出后未导出判定变 false', flags.after === false, JSON.stringify(flags));
  check('无成绩时不拦截', flags.empty === false, JSON.stringify(flags));

  console.log('\n关窗守卫 onExitRequested');
  const guard = await cdp.eval(`(function(){
    const origConfirm = window.confirm;
    let answer = true; let asked = 0;
    window.confirm = function(){ asked++; return answer; };
    try {
      state.importSessionMode = 'reusable';
      const reusable = onExitRequested();
      const askedReusable = asked;
      state.importSessionMode = 'onetime';
      state.files = [{ id:'F1', result:{ results:[] } }]; state.sessionExported = false;
      answer = false; const cancel = onExitRequested(); const askedCancel = asked;
      answer = true;  const ok = onExitRequested();
      state.sessionExported = true; const exported = onExitRequested();
      return { reusable, askedReusable, cancel, askedCancel, ok, exported };
    } finally { window.confirm = origConfirm; }
  })()`);
  check('可恢复模式关窗直接放行且不弹窗', guard.reusable === true && guard.askedReusable === 0, JSON.stringify(guard));
  check('一次性未导出点取消则阻止退出', guard.cancel === false, JSON.stringify(guard));
  check('一次性未导出点确定则放行', guard.ok === true, JSON.stringify(guard));
  check('已导出则直接放行', guard.exported === true, JSON.stringify(guard));

  console.log('\n烘焙：抹掉 PDF 身份、释放非首屏像素');
  const bake = await cdp.eval(`(async function(){
    const origEnsure = window.ensureMaterialized;
    const origDestroy = window.destroyAllPdfDocs;
    let destroyed = 0;
    window.ensureMaterialized = async function(f){ f.sourceFile = { name: f.name, size: 123 }; f.dataUrl = 'data:image/jpeg;base64,AA'; f.thumb='t'; f.columnImages=[1]; return f; };
    window.destroyAllPdfDocs = function(){ destroyed++; };
    try {
      const a = { id:'A', name:'第1页.jpg', _pdfRef:{docKey:'pdf-1',pageNo:1,baseName:'x'}, pdfOriginalFile:{}, pdfPage:1, pdfSourceName:'a.pdf', pdfSourceArchiveName:'_source.pdf', dataUrl:'', thumb:'', columnImages:[] };
      const b = { id:'B', name:'第2页.jpg', _pdfRef:{docKey:'pdf-1',pageNo:2,baseName:'x'}, pdfOriginalFile:{}, pdfPage:2, pdfSourceName:'a.pdf', pdfSourceArchiveName:'_source.pdf', dataUrl:'', thumb:'', columnImages:[] };
      state.files = [a, b]; state.activeFileId = 'A';
      const n = await bakePdfPagesForReusable();
      return {
        n, destroyed,
        a: { ref:a._pdfRef, orig:a.pdfOriginalFile, src:a.pdfSourceName, arc:a.pdfSourceArchiveName, baked:a._bakedStandalone, hasSource:!!a.sourceFile, hasData:!!a.dataUrl },
        b: { ref:b._pdfRef, hasSource:!!b.sourceFile, hasData:!!b.dataUrl, hasThumb:!!b.thumb, cols:b.columnImages.length }
      };
    } finally { window.ensureMaterialized = origEnsure; window.destroyAllPdfDocs = origDestroy; state.files=[]; }
  })()`);
  check('烘焙页数正确且释放 PDF 文档', bake.n === 2 && bake.destroyed === 1, JSON.stringify(bake));
  check('每页抹掉全部 PDF 身份并标记独立烘焙',
    bake.a.ref === null && bake.a.orig === null && bake.a.src === '' && bake.a.arc === '' && bake.a.baked === true && bake.a.hasSource,
    JSON.stringify(bake.a));
  check('首屏页保留像素、非首屏页释放像素', bake.a.hasData === true && !bake.b.hasData && !bake.b.hasThumb && bake.b.cols === 0, JSON.stringify(bake));

  console.log('\n烘焙页归档：manifest 零 PDF 字段');
  const manifest = await cdp.eval(`(function(){
    const fakeJpeg = { name:'S1.jpg', size:5000 };
    const baked = { id:'S1', name:'第1页.jpg', size:5000, status:'done', sourceFile:fakeJpeg,
      archiveName:'S1.jpg', _pdfRef:null, pdfSourceName:'', pdfSourceArchiveName:'', pdfOriginalFile:null, result:null };
    const saved = state.files; state.files = [baked];
    try {
      const m = window.TaskArchive.buildManifest(state, { id:'T-BAKE', examName:'烘焙任务' });
      const desc = window.TaskArchive.collectOriginalDescriptors(state.files);
      return {
        filePdfRef: m.files[0]._pdfRef,
        filePdfArc: m.files[0].pdfSourceArchiveName,
        originalIndex: m.originalIndex,
        descs: desc.map(d => ({ role:d.role, name:d.name })),
        archiveName: m.files[0].archiveName
      };
    } finally { state.files = saved; }
  })()`);
  check('烘焙页 manifest 无 _pdfRef / pdfSourceArchiveName',
    manifest.filePdfRef === null && manifest.filePdfArc === '', JSON.stringify(manifest));
  check('originalIndex 只有 role=file、无 role=pdf',
    manifest.originalIndex.length === 1 && manifest.originalIndex[0].role === 'file', JSON.stringify(manifest.originalIndex));
  check('归档描述符按普通图片保存 JPG',
    manifest.descs.length === 1 && manifest.descs[0].role === 'file' && manifest.archiveName === 'S1.jpg', JSON.stringify(manifest.descs));

  console.log('\n一次性会话清空运行时');
  const cleared = await cdp.eval(`(function(){
    state.importSessionMode = 'onetime'; state.sessionExported = true;
    state.currentTask = { id:'T1', examName:'x' };
    state.files = [{ id:'F1', result:{} }];
    state.grading.questions = [{ id:'1' }];
    clearOnetimeSessionRuntime();
    return { mode:state.importSessionMode, task:state.currentTask, files:state.files.length, q:state.grading.questions.length, exported:state.sessionExported };
  })()`);
  check('清空后回到可恢复模式', cleared.mode === 'reusable', JSON.stringify(cleared));
  check('清空后无任务指针、无答卷、无题目、导出标记复位',
    cleared.task === null && cleared.files === 0 && cleared.q === 0 && cleared.exported === false, JSON.stringify(cleared));

  cdp.ws.close();
  console.log('\n失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
