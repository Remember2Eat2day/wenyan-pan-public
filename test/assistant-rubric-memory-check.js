'use strict';

/**
 * 阅卷助手细则链路真实浏览器验证（1.0.18 读法 B）。
 *
 * 运行方式：
 *   RUN_TEST=assistant-rubric-memory-check.js RUN_PORT=5338 RUN_CDP=9338 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 输入区旧「生成细则草稿」删除，待应用区新按钮存在；
 *   2) 有草稿但细则未齐时按钮 P0 醒目，细则齐备后降级；
 *   3) 生成细则请求带 memory，且不会再自动发送输入框内容；
 *   4) 失败时材料 / 答案草稿保留，notice 内嵌「重新生成细则」重试；
 *   5) 单条按钮命名为「重新生成该细则」。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9338);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5338/';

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
    const ready = await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined' && typeof generateAssistantDrafts === 'function'`);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  console.log('\n[按钮位置与初始状态]');
  const buttons = JSON.parse(await cdp.eval(`(function(){
    state.assistant.drafts = [];
    renderAssistant();
    const oldBtn = document.getElementById('btnAssistantGenerate');
    const btn = document.getElementById('btnAssistantGenerateAll');
    return JSON.stringify({
      oldAbsent: !oldBtn,
      newPresent: !!btn,
      text: btn ? btn.textContent : '',
      disabled: btn ? btn.disabled : null
    });
  })()`));
  check('输入区旧按钮已删除', buttons.oldAbsent, buttons);
  check('待应用区新按钮存在且无草稿时禁用', buttons.newPresent && buttons.disabled === true, buttons);
  check('无草稿时文案为生成细则', buttons.text === '生成细则', buttons);

  console.log('\n[细则未齐时醒目提醒]');
  const pending = JSON.parse(await cdp.eval(`(function(){
    state.assistant.drafts = [
      { id: 'd1', qid: '16', material: '材料一', answer: '答案甲', rubric: '', requirements: '', applied: false },
      { id: 'd2', qid: '17', material: '材料二', answer: '答案乙', rubric: '', requirements: '', applied: false }
    ];
    renderAssistant();
    const btn = document.getElementById('btnAssistantGenerateAll');
    return JSON.stringify({ next: btn.classList.contains('btn-next'), text: btn.textContent, disabled: btn.disabled });
  })()`));
  check('细则未齐时按钮为 P0 醒目态', pending.next && !pending.disabled, pending);
  check('首次生成文案为生成细则', pending.text === '生成细则', pending);

  console.log('\n[请求带长期记忆且不自动发送]');
  const generated = JSON.parse(await cdp.eval(`(async function(){
    const memory = {
      items: [
        { id: 'm1', category: 'qid', text: '大题拆小问', enabled: true },
        { id: 'm2', category: 'rule', text: '意思对即可给分', enabled: true },
        { id: 'm3', category: 'rule', text: '停用记忆', enabled: false }
      ]
    };
    state.assistant.memory = memory;
    document.getElementById('assistantInput').value = '这段输入不应该被自动发送';
    const calls = [];
    const realFetch = window.fetch;
    window.fetch = async function(url, opts){
      calls.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, json: async function(){ return {
        ok: true,
        items: [
          { qid: '16', standard: '答案甲', rubric: '第16题按点给分' },
          { qid: '17', standard: '答案乙', rubric: '第17题按点给分' }
        ]
      }; } };
    };
    await generateAssistantDrafts();
    window.fetch = realFetch;
    const btn = document.getElementById('btnAssistantGenerateAll');
    return JSON.stringify({
      callCount: calls.length,
      url: calls[0] && calls[0].url,
      hasMemory: !!(calls[0] && calls[0].body && calls[0].body.memory),
      memoryText: calls[0] && calls[0].body && calls[0].body.memory.items.map(function(x){return x.text;}).join('|'),
      inputKept: document.getElementById('assistantInput').value,
      rubrics: state.assistant.drafts.map(function(d){return d.rubric;}),
      next: btn.classList.contains('btn-next'),
      btnStep: btn.classList.contains('btn-step'),
      btnText: btn.textContent
    });
  })()`));
  check('只调用 /api/reference 一次', generated.callCount === 1 && generated.url === '/api/reference', generated);
  check('请求体带长期记忆', generated.hasMemory && generated.memoryText.indexOf('大题拆小问') >= 0, generated);
  check('输入框内容未被自动发送', generated.inputKept === '这段输入不应该被自动发送', generated);
  check('细则写回全部草稿', generated.rubrics.every((x) => String(x).length > 0), generated);
  check('细则齐备后按钮降级', !generated.next && generated.btnStep && generated.btnText === '重新生成细则', generated);

  console.log('\n[失败保留草稿并内嵌重试]');
  const failedCase = JSON.parse(await cdp.eval(`(async function(){
    state.assistant.drafts[0].rubric = '';
    renderAssistant();
    const before = state.assistant.drafts.map(function(d){ return d.material + '/' + d.answer; });
    const realFetch = window.fetch;
    window.fetch = async function(){ return { ok: true, json: async function(){ return { ok: false, code: 'TEST_FAIL', message: '模拟失败' }; } }; };
    await generateAssistantDrafts();
    window.fetch = realFetch;
    const notice = document.getElementById('assistantNotice');
    const retry = notice.querySelector('.assistant-retry');
    const btn = document.getElementById('btnAssistantGenerateAll');
    return JSON.stringify({
      draftsKept: JSON.stringify(before) === JSON.stringify(state.assistant.drafts.map(function(d){ return d.material + '/' + d.answer; })),
      noticeText: notice.textContent,
      retryText: retry ? retry.textContent : '',
      next: btn.classList.contains('btn-next'),
      busy: assistantBusy
    });
  })()`));
  check('材料与答案草稿未丢', failedCase.draftsKept, failedCase);
  check('失败提示说明可重试', failedCase.noticeText.indexOf('已保留') >= 0, failedCase);
  check('通知区有重新生成细则入口', failedCase.retryText === '重新生成细则', failedCase);
  check('失败后按钮恢复醒目可点', failedCase.next && failedCase.busy === false, failedCase);

  console.log('\n[单条按钮消歧义]');
  const single = JSON.parse(await cdp.eval(`(function(){
    openDraftEditor(0);
    const modal = document.getElementById('draftEditorModal');
    const texts = Array.from(modal.querySelectorAll('button')).map(function(b){ return b.textContent.trim(); });
    closeDraftEditor();
    return JSON.stringify({ hasSingle: texts.indexOf('重新生成该细则') >= 0, texts: texts });
  })()`));
  check('草稿详情按钮命名为重新生成该细则', single.hasSingle, single);

  cdp.ws.close();
  console.log(`\n通过 ${passed} 项，失败 ${failed} 项\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('失败:', e && e.stack || e); process.exit(1); });
