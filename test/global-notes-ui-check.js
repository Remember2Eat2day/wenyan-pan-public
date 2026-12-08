'use strict';

/**
 * 设置页去重与总体说明按钮化专项（1.0.20）。
 *
 * 运行方式：
 *   RUN_TEST=global-notes-ui-check.js RUN_PORT=5344 RUN_CDP=9344 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 设置页重复「阅卷参数」区块与三个旧 id 零残留；
 *   2) 试卷批改里按钮名称为「设置阅卷总体说明」且为醒目态；
 *   3) 点按钮打开二级弹窗并带入当前说明；
 *   4) 保存写回 state + localStorage，取消只关窗不改数据；
 *   5) 保存空内容先弹风险确认，选「否」恢复原文，选「是」才清空。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9344);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5344/';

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
      const detail = (d.exception && (d.exception.description || d.exception.value)) || d.text;
      throw new Error(detail + (d.lineNumber !== undefined ? ` (line ${d.lineNumber})` : ''));
    }
    return r.result.value;
  }
}

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + '\n      ' + JSON.stringify(detail)); }
}

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  if (!page) throw new Error('未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined'`)) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  // 写入一份老师原说明并刷新，验证恢复链路仍能从 settings 读到 notes。
  await cdp.eval(`(function(){
    localStorage.setItem('answer-sheet-grader.settings.v1', JSON.stringify({
      grading: { notes: '老师原说明：意思对就算对', questions: [] },
      channel: { channel: 'demo' }
    }));
    location.reload();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined' && state.grading.notes.indexOf('老师原说明') >= 0`)) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  console.log('\n[设置页结构]');
  const structure = JSON.parse(await cdp.eval(`(function(){
    return JSON.stringify({
      api: !!document.querySelector('[data-settings-area="api"]'),
      appearance: !!document.querySelector('[data-settings-area="appearance"]'),
      grading: !!document.querySelector('[data-settings-area="grading"]'),
      oldIds: ['cfgThreshold2','cfgRounding2','cfgGlobalNotes2'].filter(function(id){ return !!document.getElementById(id); })
    });
  })()`));
  check('设置页只保留接口与外观两卡', structure.api && structure.appearance && !structure.grading, structure);
  check('三个旧重复控件已从 DOM 清除', structure.oldIds.length === 0, structure);

  console.log('\n[按钮与弹窗]');
  const entry = JSON.parse(await cdp.eval(`(function(){
    const btn = document.getElementById('btnOpenGlobalNotes');
    return JSON.stringify({
      exists: !!btn,
      text: btn ? btn.textContent.trim() : '',
      hasStepClass: btn ? btn.classList.contains('btn-step') : false,
      inGrading: btn ? !!btn.closest('[data-module="grading"]') : false
    });
  })()`));
  check('试卷批改里有醒目按钮', entry.exists && entry.inGrading && entry.hasStepClass, entry);
  check('按钮名称为「设置阅卷总体说明」且不含"本次"', entry.text === '设置阅卷总体说明', entry);

  const opened = JSON.parse(await cdp.eval(`(function(){
    document.getElementById('btnOpenGlobalNotes').click();
    const modal = document.getElementById('globalNotesModal');
    return JSON.stringify({
      visible: !modal.hidden,
      value: document.getElementById('cfgGlobalNotes').value,
      confirmHidden: document.getElementById('globalNotesClearConfirm').hidden
    });
  })()`));
  check('点按钮打开二级弹窗并带入当前说明', opened.visible && opened.value === '老师原说明：意思对就算对', opened);
  check('打开时清空确认层默认隐藏', opened.confirmHidden === true, opened);

  console.log('\n[保存与取消]');
  const saved = JSON.parse(await cdp.eval(`(function(){
    document.getElementById('cfgGlobalNotes').value = '新版说明：只写结论最多一半分';
    document.getElementById('btnGlobalNotesSave').click();
    return JSON.stringify({
      stateNotes: state.grading.notes,
      storedNotes: JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}').grading.notes,
      modalHidden: document.getElementById('globalNotesModal').hidden
    });
  })()`));
  check('保存写回 state 与 localStorage', saved.stateNotes === '新版说明：只写结论最多一半分' && saved.storedNotes === saved.stateNotes, saved);
  check('保存后弹窗关闭', saved.modalHidden === true, saved);

  const cancelled = JSON.parse(await cdp.eval(`(function(){
    document.getElementById('btnOpenGlobalNotes').click();
    document.getElementById('cfgGlobalNotes').value = '不该被保存的内容';
    document.getElementById('btnGlobalNotesCancel').click();
    return JSON.stringify({
      stateNotes: state.grading.notes,
      modalHidden: document.getElementById('globalNotesModal').hidden
    });
  })()`));
  check('取消只关窗不改数据', cancelled.stateNotes === '新版说明：只写结论最多一半分' && cancelled.modalHidden, cancelled);

  console.log('\n[清空风险确认]');
  const confirmFlow = JSON.parse(await cdp.eval(`(function(){
    document.getElementById('btnOpenGlobalNotes').click();
    const before = state.grading.notes;
    document.getElementById('cfgGlobalNotes').value = '';
    document.getElementById('btnGlobalNotesSave').click();
    const confirmShown = !document.getElementById('globalNotesClearConfirm').hidden;
    const stateUnchangedAfterClick = state.grading.notes === before;
    document.getElementById('btnGlobalNotesClearNo').click();
    return JSON.stringify({
      before: before,
      confirmShown: confirmShown,
      stateUnchangedAfterClick: stateUnchangedAfterClick,
      restored: document.getElementById('cfgGlobalNotes').value,
      confirmHiddenAgain: document.getElementById('globalNotesClearConfirm').hidden,
      stillOpen: !document.getElementById('globalNotesModal').hidden
    });
  })()`));
  check('保存空内容先弹风险确认且不改数据', confirmFlow.confirmShown && confirmFlow.stateUnchangedAfterClick, confirmFlow);
  check('选「否」恢复原文并留在弹窗', confirmFlow.restored === confirmFlow.before && confirmFlow.confirmHiddenAgain && confirmFlow.stillOpen, confirmFlow);

  const cleared = JSON.parse(await cdp.eval(`(function(){
    document.getElementById('cfgGlobalNotes').value = '';
    document.getElementById('btnGlobalNotesSave').click();
    document.getElementById('btnGlobalNotesClearYes').click();
    return JSON.stringify({
      stateNotes: state.grading.notes,
      storedNotes: JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}').grading.notes,
      modalHidden: document.getElementById('globalNotesModal').hidden
    });
  })()`));
  check('选「是」才真正清空并写回', cleared.stateNotes === '' && cleared.storedNotes === '' && cleared.modalHidden, cleared);

  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
