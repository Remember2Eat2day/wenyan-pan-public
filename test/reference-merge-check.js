'use strict';

/**
 * 参考答案模块折叠进助手专项（1.0.23）。
 *
 * 运行方式：
 *   RUN_TEST=reference-merge-check.js RUN_PORT=5350 RUN_CDP=9350 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 左侧导航不再有参考答案模块，参考编辑器弹窗也从 DOM 移除；
 *   2) 拆题模式开关可切换，开启后提示语变化，发送成功后自动关闭；
 *   3) 演示通道能按题号把整段答案拆成多条草稿；
 *   4) 草稿编辑弹窗可改题号，改后回到待应用；
 *   5) 助手应用草稿仍写回试卷批改，并同步 state.reference。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9350);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5350/';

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

  console.log('\n[导航与 DOM]');
  const structure = JSON.parse(await cdp.eval(`(function(){
    return JSON.stringify({
      tabs: Array.from(document.querySelectorAll('#moduleTabs .module-tab')).map(function(b){ return b.dataset.module; }),
      sections: Array.from(document.querySelectorAll('.module')).map(function(m){ return m.dataset.module; }),
      referenceModal: !!document.getElementById('referenceEditorModal'),
      splitBtn: !!document.getElementById('btnAssistantSplitMode'),
      splitHint: !!document.getElementById('assistantSplitHint')
    });
  })()`));
  check('导航只剩四个模块且无参考答案',
    structure.tabs.length === 4 && structure.tabs.indexOf('reference') < 0
    && structure.sections.indexOf('reference') < 0, structure);
  check('参考答案编辑器弹窗已移除', !structure.referenceModal, structure);
  check('拆题模式开关与提示存在', structure.splitBtn && structure.splitHint, structure);

  console.log('\n[拆题模式开关]');
  const toggle = JSON.parse(await cdp.eval(`(function(){
    const btn = document.getElementById('btnAssistantSplitMode');
    const input = document.getElementById('assistantInput');
    const hint = document.getElementById('assistantSplitHint');
    btn.click();
    const on = { pressed: btn.getAttribute('aria-pressed'), text: btn.textContent.trim(), hint: !hint.hidden, ph: input.placeholder };
    btn.click();
    const off = { pressed: btn.getAttribute('aria-pressed'), hint: !hint.hidden, ph: input.placeholder };
    return JSON.stringify({ on, off });
  })()`));
  check('开启后 aria-pressed=true、提示显示、占位文案切换',
    toggle.on.pressed === 'true' && toggle.on.hint === true
    && toggle.on.ph.indexOf('整段') >= 0 && toggle.on.text.indexOf('开') >= 0, toggle);
  check('关闭后恢复默认态', toggle.off.pressed === 'false' && toggle.off.hint === false, toggle);

  console.log('\n[整段答案拆题发送]');
  const sent = JSON.parse(await cdp.eval(`(async function(){
    switchModule('assistant');
    state.channel.channel = 'demo';
    state.assistant.drafts = [];
    state.assistant.history = [];
    // 1.2.1 起拆题结果按题号硬过滤：批改区没有的题号会被忽略，所以先把题目配齐
    state.grading.questions = ['16（1）', '16（2）', '17'].map(function(id){
      return { id: id, label: '', type: 'ai', points: 2, standard: '', rubric: { text: '' } };
    });
    document.getElementById('btnAssistantSplitMode').click();
    document.getElementById('assistantInput').value = '16.（1）甲\\n16.（2）乙\\n17. 丙';
    await assistantSend();
    return JSON.stringify({
      qids: state.assistant.drafts.map(function(d){ return d.qid; }),
      answers: state.assistant.drafts.map(function(d){ return d.answer; }),
      pressed: document.getElementById('btnAssistantSplitMode').getAttribute('aria-pressed'),
      input: document.getElementById('assistantInput').value
    });
  })()`));
  check('演示通道按题号拆成三条草稿',
    sent.qids.length === 3 && sent.qids.join('|') === '16（1）|16（2）|17', sent);
  check('每题答案不串位', sent.answers.join('|') === '甲|乙|丙', sent);
  check('发送成功后自动关闭拆题模式并清空输入',
    sent.pressed === 'false' && sent.input === '', sent);

  console.log('\n[草稿题号可改]');
  const qidEdit = JSON.parse(await cdp.eval(`(function(){
    const d = state.assistant.drafts[0];
    if (!d) return JSON.stringify({ noDraft: true });
    d.applied = true;
    openDraftEditor(0);
    const input = document.querySelector('#draftEditorBody .draft-qid-input');
    input.value = '18（1）';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return JSON.stringify({
      qid: d.qid,
      applied: d.applied,
      title: document.getElementById('draftEditorTitle').textContent,
      row: (document.querySelector('#assistantDrafts .assistant-draft-row b') || {}).textContent
    });
  })()`));
  check('改题号后 qid 更新、回到待应用',
    qidEdit.qid === '18（1）' && qidEdit.applied === false, qidEdit);
  check('标题与清单行同步显示新题号',
    qidEdit.title.indexOf('18（1）') >= 0 && qidEdit.row === '18（1）', qidEdit);

  console.log('\n[应用草稿与底层同步]');
  const applied = JSON.parse(await cdp.eval(`(function(){
    closeDraftEditor();
    const d = state.assistant.drafts[0];
    d.qid = '18（1）';
    d.answer = '新答案';
    state.grading.questions = [{ id: '18（1）', label: '', type: 'ai', points: 2, standard: '', rubric: { text: '' } }];
    state.reference.items = [{ qid: '18（1）', standard: '', rubric: '', edited: false }];
    const ok = applyAssistantDraft(d.id);
    const q = state.grading.questions.find(function(x){ return x.id === '18（1）'; });
    const ref = state.reference.items[0];
    return JSON.stringify({ ok, applied: d.applied, qStandard: q.standard, refStandard: ref.standard, refSynced: !!ref.syncedFromAssistant });
  })()`));
  check('草稿应用写回试卷批改题目',
    applied.ok && applied.applied === true && applied.qStandard === '新答案', applied);
  check('底层 state.reference 仍被同步',
    applied.refStandard === '新答案' && applied.refSynced === true, applied);

  console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
