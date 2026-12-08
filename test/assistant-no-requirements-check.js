'use strict';

/**
 * 助手草稿「总体要求」删除专项（1.0.19）。
 *
 * 运行方式：
 *   RUN_TEST=assistant-no-requirements-check.js RUN_PORT=5342 RUN_CDP=9342 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 老草稿 requirements 在启动加载时被白名单清空；
 *   2) 点击草稿后的二级编辑弹窗不再显示「总体要求」；
 *   3) 即使草稿被手工塞回 requirements，生成细则输入与应用写回都不碰它；
 *   4) 老师自己的「本次阅卷总体说明」保留且不被助手应用覆盖；
 *   5) 助手解析结果即使带 requirements，也不会落成草稿字段。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9342);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5342/';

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

  // 先清干净，再写入一份带旧 requirements 的 localStorage，然后刷新验证迁移。
  await cdp.eval(`(function(){
    localStorage.removeItem('answer-sheet-grader.settings.v1');
    return true;
  })()`);
  await cdp.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined'`)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  await cdp.eval(`(function(){
    localStorage.setItem('answer-sheet-grader.settings.v1', JSON.stringify({
      grading: {
        notes: '老师自己定的总体尺度',
        questions: [{ id: '16（1）', label: '', type: 'ai', points: 10, standard: '', rubric: { text: '' } }]
      },
      assistant: {
        drafts: [{
          id: 'old-draft-1', qid: '16（1）', material: '旧材料', answer: '旧答案', rubric: '',
          requirements: '旧总体要求不应保留', applied: false, createdAt: Date.now()
        }],
        history: [], memory: { items: [] }, pendingMemory: null
      }
    }));
    location.reload();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined' && state.assistant.drafts.length > 0`)) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  console.log('\n[旧数据迁移]');
  const migrated = JSON.parse(await cdp.eval(`(function(){
    const d = state.assistant.drafts[0];
    return JSON.stringify({
      draftCount: state.assistant.drafts.length,
      hasRequirements: d ? Object.prototype.hasOwnProperty.call(d, 'requirements') : null,
      material: d ? d.material : '',
      teacherNotes: state.grading.notes,
      storedHasRequirements: JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}')
        .assistant.drafts.some(function(x){ return Object.prototype.hasOwnProperty.call(x, 'requirements'); })
    });
  })()`));
  check('旧草稿被保留但 requirements 字段被清空', migrated.draftCount === 1 && migrated.hasRequirements === false, migrated);
  check('老师自己的总体说明未被清空', migrated.teacherNotes === '老师自己定的总体尺度', migrated);
  check('写回 localStorage 的草稿也不再含 requirements', migrated.storedHasRequirements === false, migrated);

  console.log('\n[草稿二级编辑弹窗]');
  const editor = JSON.parse(await cdp.eval(`(function(){
    openDraftEditor(0);
    const modal = document.getElementById('draftEditorModal');
    const text = modal.textContent;
    closeDraftEditor();
    return JSON.stringify({
      hasOverall: text.indexOf('总体要求') >= 0,
      hasMaterial: text.indexOf('题干 / 材料') >= 0,
      hasAnswer: text.indexOf('标准答案') >= 0,
      hasRubric: text.indexOf('评分细则草稿') >= 0
    });
  })()`));
  check('二级编辑弹窗不再显示总体要求', editor.hasOverall === false, editor);
  check('每题材料 / 答案 / 细则字段仍在', editor.hasMaterial && editor.hasAnswer && editor.hasRubric, editor);

  console.log('\n[生成细则与应用写回]');
  const chain = JSON.parse(await cdp.eval(`(function(){
    const d = state.assistant.drafts[0];
    d.requirements = '手工塞回的总体要求';
    const src = assistantReferenceSource([d]);
    const before = state.grading.notes;
    const result = applyAssistantDraft(d.id);
    return JSON.stringify({
      referenceHasRequirement: src.referenceText.indexOf('评分要求') >= 0 || src.referenceText.indexOf('手工塞回') >= 0,
      notesBefore: before,
      notesAfter: state.grading.notes,
      applied: result,
      draftHasRequirements: Object.prototype.hasOwnProperty.call(d, 'requirements')
    });
  })()`));
  check('细则生成输入不再携带总体要求', chain.referenceHasRequirement === false, chain);
  check('应用草稿不覆盖老师总体说明', chain.notesAfter === chain.notesBefore, chain);
  check('应用草稿本身成功', chain.applied === true, chain);

  console.log('\n[助手解析结果]');
  const parsed = JSON.parse(await cdp.eval(`(function(){
    state.assistant.drafts = [];
    createAssistantDrafts({
      qids: ['17'], materials: { '17': '甲' }, answers: { '17': '乙' }, requirements: '总体要求'
    });
    const d = state.assistant.drafts.find(function(x){ return x.qid === '17'; });
    return JSON.stringify({
      draftCreated: !!d,
      hasRequirements: d ? Object.prototype.hasOwnProperty.call(d, 'requirements') : null,
      material: d ? d.material : '',
      answer: d ? d.answer : ''
    });
  })()`));
  check('助手解析出材料/答案时会建草稿', parsed.draftCreated && parsed.material === '甲' && parsed.answer === '乙', parsed);
  check('解析结果带 requirements 也不会落成草稿字段', parsed.hasRequirements === false, parsed);

  cdp.ws.close();
  console.log(`\n通过 ${passed} 项，失败 ${failed} 项\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('失败:', e && e.stack || e); process.exit(1); });
