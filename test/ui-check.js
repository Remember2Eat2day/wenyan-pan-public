'use strict';
/**
 * 端到端 UI 验证（可选）：
 *   1) 启动服务：node server.js --port 5188
 *   2) 启动无头浏览器（任选其一）：
 *      Edge : "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --headless=new --remote-debugging-port=9222 --user-data-dir=%TEMP%\asg-profile http://127.0.0.1:5188/
 *      Chrome: chrome --headless=new --remote-debugging-port=9222 --user-data-dir=%TEMP%\asg-profile http://127.0.0.1:5188/
 *   3) 运行：node test/ui-check.js
 * 截图输出目录可用 SHOT_DIR 环境变量指定（默认为系统临时目录下的 answer-sheet-grader-shots）。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const OUT = process.env.SHOT_DIR || path.join(os.tmpdir(), 'answer-sheet-grader-shots');
fs.mkdirSync(OUT, { recursive: true });

const CDP_HOST = '127.0.0.1';
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5188/';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); this.events = []; }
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
      } else if (msg.method) {
        c.events.push(msg);
      }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error('timeout ' + method)); } }, 60000);
    });
  }
  async eval(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async shot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  }
}

(async () => {
  const targets = await getJSON(`http://${CDP_HOST}:${CDP_PORT}/json`);
  // Edge 首次启动可能插入 edge://sync-confirmation 等内部页，优先选普通空白页或目标应用页。
  const page = targets.find((t) => t.type === 'page' && (t.url === APP_URL || t.url.startsWith('about:blank')))
    || targets.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');

  const errors = [];
  cdp.ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('EXCEPTION: ' + JSON.stringify(msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text));
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push('CONSOLE: ' + msg.params.entry.text);
    }
  });

  await cdp.eval(`location.href = "${APP_URL}"`);
  await new Promise((r) => setTimeout(r, 2500));

  // 清空浏览器里的旧配置，保证每次验证都用最新的默认规则
  await cdp.eval(`(function(){ try { localStorage.clear(); } catch(e) {} return true; })()`);
  await cdp.eval(`location.reload()`);
  await new Promise((r) => setTimeout(r, 2500));
  // 演示通道阅卷前有确认弹窗：脚本里一律按「仍要演示」处理，避免原生弹窗卡住 CDP
  await cdp.eval(`window.confirm = function(){ return true; }; true`);

  /* ---------- 0) 默认题库的评分细则应为单文本 ---------- */
  const preset = await cdp.eval(`(function(){
    window.__seedQuestions = JSON.parse(JSON.stringify(state.grading.questions));
    window.__seedReference = JSON.parse(JSON.stringify(state.reference));
    return JSON.stringify(state.grading.questions.map(q => ({id:q.id, type:q.type, hasText: !!(q.rubric && typeof q.rubric.text === 'string'), len: (q.rubric && q.rubric.text || '').length })));
  })()`);
  console.log('默认题库细则:', preset);

  /* ---------- 1) 导入 3 张图片：两份答题卡，其中一份为 2 页 ---------- */
  const upload = await cdp.eval(`(async () => {
    async function makeFile(label) {
      const canvas = document.createElement('canvas');
      canvas.width = 900; canvas.height = 1200;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0,0,900,1200);
      ctx.fillStyle = '#111'; ctx.font = '30px sans-serif';
      ctx.fillText('1. 北京', 80, 160);
      ctx.fillText('2. 12.5', 80, 260);
      ctx.fillText('3. 甲|乙', 80, 360);
      ctx.fillText('4. 光合作用把光能转化为化学能', 80, 460);
      ctx.fillText('5. 测试作答', 80, 560);
      ctx.fillText(label, 80, 100);
      const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
      return new File([blob], label, { type: 'image/png' });
    }
    const f1 = await makeFile('张三-01.png');
    const f2 = await makeFile('李四-01.png');
    const f3 = await makeFile('李四-02.png');
    await addFiles([f1]);
    await addFiles([f2]);
    await addFiles([f3]);
    return state.files.length + ' files';
  })()`);
  console.log('上传结果:', upload);
  // 新导入会清空任务私有题目与参考答案；这里恢复种子数据以继续验证原有题目区交互。
  await cdp.eval(`(function(){
    state.grading.questions = JSON.parse(JSON.stringify(window.__seedQuestions || []));
    state.reference = Object.assign(state.reference, JSON.parse(JSON.stringify(window.__seedReference || {})));
    renderRules(); saveSettings();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 600));

  /* ---------- 1b) 把第 3 张设为「并入上一张」（跨页续页） ---------- */
  const grouped = await cdp.eval(`(function(){
    const btns = Array.from(document.querySelectorAll('.sheet-link'));
    if (btns.length < 2) return 'no-link-buttons:' + btns.length;
    btns[1].click(); // 第 3 张图片
    const groups = buildGroups();
    return JSON.stringify({
      links: btns.length,
      continuation: state.files.map(f => !!f.continuation),
      groups: groups.map(g => ({ name: g.name, pages: g.pages.length }))
    });
  })()`);
  console.log('续页分组:', grouped);
  await cdp.shot(path.join(OUT, '01-upload.png'));

  /* ---------- 1c) 题目清单与弹窗：细则单输入框，填入示例后可回显 ---------- */
  const list = await cdp.eval(`(function(){
    const rows = document.querySelectorAll('#rulesBody .rule-row-item');
    const first = rows[0] && rows[0].querySelector('.rule-row-open');
    const css = getComputedStyle(document.querySelector('#rulesBody'));
    return JSON.stringify({
      rows: rows.length,
      firstLabel: first && first.querySelector('.rule-row-qid').textContent,
      hasPoints: !!(rows[0] && rows[0].querySelector('.rule-row-points')),
      hasType: !!(rows[0] && rows[0].querySelector('.rule-row-type')),
      hasStatus: !!(first && first.querySelector('.rule-row-status')),
      innerScroll: css.overflowY === 'auto' || css.overflowY === 'scroll',
      materialGroups: document.querySelectorAll('#rulesBody .rule-group-row').length
    });
  })()`);
  console.log('题目按行清单:', list);

  // 行内直接改判分方式与分值，弹窗不再重复这两项
  const inlineEdit = await cdp.eval(`(function(){
    const typeBtn = document.querySelector('#rulesBody .rule-row-type');
    if (!typeBtn) return { ok:false, reason:'no-type-button' };
    const oldType = state.grading.questions[0].type;
    const oldPoints = state.grading.questions[0].points;
    typeBtn.click();
    const pop = document.querySelector('#typePopover');
    const options = Array.from(pop.querySelectorAll('.ui-popover-item'));
    const target = options.find(b=>b.textContent==='AI 智能判分');
    if (!target) return { ok:false, reason:'no-option' };
    target.click();
    const typeText = document.querySelector('#rulesBody .rule-row-type').textContent;
    const ptsBtn = document.querySelector('#rulesBody .rule-row-points');
    ptsBtn.click();
    const input = document.querySelector('#rulesBody .rule-row-points-input');
    if (!input) return { ok:false, reason:'no-input' };
    input.value = '9';
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    const row = document.querySelector('#rulesBody .rule-row-item');
    const changedType = state.grading.questions[0].type;
    const changedPoints = state.grading.questions[0].points;
    const pointsText = row.querySelector('.rule-row-points').textContent;
    openQuestionEditor(0);
    const modalText = document.querySelector('#questionEditorBody').textContent;
    closeQuestionEditor();
    state.grading.questions[0].type = oldType;
    state.grading.questions[0].points = oldPoints;
    saveSettings();
    renderRules();
    return {
      ok:true,
      optionCount: options.length,
      expectedTypeCount: Object.keys(TYPE_LABEL).length,
      popoverClosed: pop.hidden,
      type: changedType,
      typeText,
      points: changedPoints,
      pointsText,
      modalHasType: modalText.indexOf('判分方式') >= 0,
      modalHasPoints: modalText.indexOf('满分') >= 0
    };
  })()`);
  console.log('题目行内编辑:', inlineEdit);
  if (!inlineEdit.ok || inlineEdit.optionCount !== inlineEdit.expectedTypeCount || !inlineEdit.popoverClosed
    || inlineEdit.type !== 'ai' || inlineEdit.points !== 9
    || inlineEdit.typeText.indexOf('AI 智能判分') < 0 || inlineEdit.pointsText.indexOf('9') < 0
    || inlineEdit.modalHasType || inlineEdit.modalHasPoints) {
    throw new Error('题目行内编辑判分方式与分值未生效，或弹窗仍在重复显示');
  }

  const rubric = await cdp.eval(`(function(){
    const idx = state.grading.questions.findIndex(x => x.type === 'ai');
    if (idx < 0) return 'no-ai-question';
    const openers = document.querySelectorAll('#rulesBody .rule-row-open');
    if (!openers[idx]) return 'no-row-opener';
    openers[idx].click();
    if (document.querySelector('#questionEditorModal').hidden) return 'editor-not-open';
    const box = document.querySelector('#questionEditorModal .rb-text');
    if (!box) return 'no-textarea';
    const sample = Array.from(document.querySelectorAll('#questionEditorModal .rb-mini')).find(b => b.textContent.indexOf('填入示例') >= 0);
    if (!sample) return 'no-sample-button';
    sample.click();
    const after = state.grading.questions[idx].rubric;
    const box2 = document.querySelector('#questionEditorModal .rb-text');
    return JSON.stringify({
      onlyTextKeys: Object.keys(after),
      textLen: (after.text || '').length,
      hasDims: (after.text || '').indexOf('评分维度') >= 0,
      echoMatches: box2 && box2.value === after.text,
      legacyFields: ['dimensions','points','deductions','notes'].filter(k => k in after)
    });
  })()`);
  console.log('评分细则单输入框:', rubric);
  await new Promise((r) => setTimeout(r, 400));
  await cdp.shot(path.join(OUT, '01b-rubric.png'));

  // 手动改写输入框，验证保存与题号行摘要同步
  const edited = await cdp.eval(`(function(){
    const box = document.querySelector('#questionEditorModal .rb-text');
    box.value = '只写一句：答出要点给 3 分，写错扣 1 分。';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    const q = state.grading.questions.find(x => x.type === 'ai');
    const saved = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1'));
    const savedQ = saved.grading.questions.find(x => x.id === q.id);
    const row = Array.from(document.querySelectorAll('#rulesBody .rule-row-item'))
      .find(r => r.dataset.qIndex === String(state.grading.questions.indexOf(q)));
    return JSON.stringify({
      inMemory: q.rubric.text,
      persisted: savedQ.rubric.text,
      rowStatus: row && row.querySelector('.rule-row-status').textContent
    });
  })()`);
  console.log('细则输入与保存:', edited);

  // 恢复示例细则（便于验证 AI 按维度给分时产出分项明细）
  const restored = await cdp.eval(`(function(){
    const sample = Array.from(document.querySelectorAll('#questionEditorModal .rb-mini')).find(b => b.textContent.indexOf('填入示例') >= 0);
    if (sample) sample.click();
    const q = state.grading.questions.find(x => x.type === 'ai');
    return JSON.stringify({ len: q.rubric.text.length, hasDims: q.rubric.text.indexOf('评分维度') >= 0 });
  })()`);
  console.log('恢复示例细则:', restored);

  // 弹窗翻题与关闭，验证二级界面不破坏主界面状态
  const editorNav = await cdp.eval(`(function(){
    const modal = document.querySelector('#questionEditorModal');
    const before = document.querySelector('#questionEditorPos').textContent;
    document.querySelector('#btnQuestionNext').click();
    const next = document.querySelector('#questionEditorPos').textContent;
    document.querySelector('#btnQuestionPrev').click();
    const back = document.querySelector('#questionEditorPos').textContent;
    document.querySelector('#btnQuestionEditorDone').click();
    return JSON.stringify({ before, next, back, closed: modal.hidden });
  })()`);
  console.log('弹窗翻题与关闭:', editorNav);

  /* ---------- 1d) 规则导入：旧结构自动展平，新结构原样保留 ---------- */
  const rawExample = fs.readFileSync(path.join(__dirname, '..', 'examples', 'rules.example.json'), 'utf8');
  const imported = await cdp.eval(`(function(){
    const data = JSON.parse(${JSON.stringify(rawExample)});
    const qs = data.questions.map(function(q){ ensureRubric(q); return q; });
    const legacy = { id:'QL', type:'ai', points:6, rubric:{ dimensions:[{name:'知识准确',score:4}], points:[{text:'要点',score:2}], deductions:[{condition:'错别字',score:1}], notes:'说明文字' } };
    ensureRubric(legacy);
    const modern = { id:'QM', type:'ai', points:6, rubric:{ text:'只写一句话：答出要点给 3 分' } };
    ensureRubric(modern);
    return JSON.stringify({
      example: qs.map(function(q){ return q.id + ':' + Object.keys(q.rubric).join('+') + '(' + q.rubric.text.length + ')'; }),
      legacyKeys: Object.keys(legacy.rubric),
      legacyText: legacy.rubric.text,
      modernText: modern.rubric.text
    });
  })()`);
  console.log('规则导入兼容性:', imported);

  /* ---------- 2) 触发阅卷并等待完成 ---------- */
  await cdp.eval(`document.querySelector('#btnRun').click()`);
  let status = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    status = await cdp.eval(`(function(){
      const gs = buildGroups();
      return JSON.stringify({
        running: state.running,
        groups: gs.map(g => ({ name: g.name, pages: g.pages.length, status: g.files[0].status, total: g.files[0].result && g.files[0].result.total }))
      });
    })()`);
    const s = JSON.parse(status);
    const allDone = s.groups.length > 0 && s.groups.every((g) => g.status === 'done' || g.status === 'error');
    if (!s.running && allDone) { console.log('阅卷完成:', status); break; }
    if (!s.running && s.groups.length) { console.log('阅卷结束:', status); break; }
  }
  await cdp.shot(path.join(OUT, '02-graded.png'));

  /* ---------- 2b) 跨页校验：同一题只出现一次，且标记为跨页合并 ---------- */
  const crossPage = await cdp.eval(`(function(){
    const gs = buildGroups();
    const multi = gs.find(g => g.files.length > 1);
    if (!multi) return 'no-multi-page-group';
    const res = multi.files[0].result;
    const qids = res.results.map(r => r.qid);
    const dup = qids.filter((q, i) => qids.indexOf(q) !== i);
    const merged = res.results.filter(r => r.merged).map(r => ({ qid: r.qid, pages: r.pages, answer: String(r.studentAnswer).slice(0, 40) }));
    return JSON.stringify({
      groupPages: multi.files.length,
      pageCount: res.pageCount,
      resultCount: res.results.length,
      questionCount: state.grading.questions.length,
      duplicates: dup,
      merged
    });
  })()`);
  console.log('跨页校验:', crossPage);

  /* ---------- 3) 切到评分结果页 ---------- */
  await cdp.eval(`document.querySelector('#gradingTabs .tab[data-tab="scores"]').click()`);
  await new Promise((r) => setTimeout(r, 500));
  await cdp.shot(path.join(OUT, '03-scores.png'));

  const rows = await cdp.eval(`document.querySelectorAll('#scoreBody tr').length`);
  console.log('评分表行数:', rows);
  const scoreHead = await cdp.eval(`JSON.stringify(Array.from(document.querySelectorAll('.score-table thead th')).map(x=>x.textContent.trim()))`);
  console.log('评分表表头:', scoreHead);
  const headArr = JSON.parse(scoreHead);
  if (headArr.indexOf('状态') >= 0 || headArr.length !== 8) {
    throw new Error('评分结果表应移除「状态」列且保留 8 列');
  }

  const options = await cdp.eval(`JSON.stringify(Array.from(document.querySelectorAll('#scoreSheetSelect option')).map(o => ({v:o.value, t:o.textContent})))`);
  console.log('下拉选项:', options);
  if (!JSON.parse(options).some((o) => o.t.indexOf('高三 5班 演示学生') >= 0)) {
    throw new Error('评分结果下拉未用「年级 班级 姓名」重命名');
  }

  const displayNameCheck = await cdp.eval(`(function(){
    const full = { name:'程同学.jpg', result:{ grade:'高三', className:'5班', studentName:'程芊淋' } };
    const onlyName = { name:'x.jpg', result:{ studentName:'李明' } };
    const none = { name:'原图.jpg', result:{} };
    return JSON.stringify({
      full: displayNameOfFile(full),
      group: displayNameOfGroup({ name:'程同学.jpg', files:[full] }),
      onlyName: displayNameOfFile(onlyName),
      fallback: displayNameOfFile(none)
    });
  })()`);
  console.log('身份展示名:', displayNameCheck);
  const dn = JSON.parse(displayNameCheck);
  if (dn.full !== '高三 5班 程芊淋' || dn.group !== '高三 5班 程芊淋' ||
      dn.onlyName !== '李明' || dn.fallback !== '原图.jpg') {
    throw new Error('身份展示名生成规则不符');
  }

  /* ---------- 3a) 切换答题卡：必须显示对应答题卡的结果 ---------- */
  const switchTest = await cdp.eval(`(function(){
    const sel = document.querySelector('#scoreSheetSelect');
    const before = { value: sel.value, total: document.querySelector('#scoreCards .v').textContent };
    const opts = Array.from(sel.options);
    const other = opts.find(o => o.value !== sel.value);
    if (!other) return 'only-one-sheet';
    sel.value = other.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const groups = buildGroups();
    const g = groups.find(x => x.id === other.value);
    const res = g.files[0].result;
    const expect = res.results.reduce((s,r) => s + (Number(r.score)||0), 0);
    const after = { value: sel.value, total: document.querySelector('#scoreCards .v').textContent };
    const tableQids = Array.from(document.querySelectorAll('#scoreBody tr td:first-child')).map(td => td.textContent.trim().split('第')[0]);
    const listActive = document.querySelector('.sheet-item.active .sheet-name').textContent;
    return JSON.stringify({
      before, after,
      expectedTotal: expect,
      tableMatches: tableQids.length === res.results.length,
      tableQids,
      listHighlight: listActive,
      activeFileId: state.activeFileId,
      highlightMatches: state.activeFileId === other.value || groups.find(x=>x.files.some(f=>f.id===state.activeFileId)) === g
    });
  })()`);
  console.log('切换答题卡:', switchTest);
  await new Promise((r) => setTimeout(r, 300));
  await cdp.shot(path.join(OUT, '03b-switch.png'));

  /* ---------- 3b) 评分明细列（AI 分项得分 / 扣分说明） ---------- */
  const detail = await cdp.eval(`(function(){
    const out = [];
    buildGroups().forEach(g => {
      const res = groupResult(g);
      if (!res) return;
      const rs = mergedResults(res, g.id);
      out.push({
        sheet: g.name,
        breakdown: rs.filter(r => r.breakdown && r.breakdown.length).map(r => r.qid + ':' + r.breakdown.map(b => b.name + ' ' + b.score + '/' + b.max).join(',')),
        deduction: rs.filter(r => r.deduction).map(r => r.qid + ' 扣' + r.deduction.deduction)
      });
    });
    const chips = Array.from(document.querySelectorAll('#scoreBody .bd-chip')).map(c => c.textContent.trim());
    const crossBadges = Array.from(document.querySelectorAll('#scoreBody .badge.cont')).map(b => b.textContent);
    return JSON.stringify({ perSheet: out, chips, crossBadges });
  })()`);
  console.log('评分明细:', detail);

  /* ---------- 4) 点开第一题的校正入口 ---------- */
  await cdp.eval(`(function(){const b=document.querySelector('#scoreBody button'); if(b) b.click(); return !!b;})()`);
  await new Promise((r) => setTimeout(r, 400));
  await cdp.shot(path.join(OUT, '04-edit.png'));

  /* ---------- 5) 执行一次人工校正：改分 + 状态 ---------- */
  const before = await cdp.eval(`(function(){
    const g = currentScoreGroup(); const rs = mergedResults(groupResult(g), g.id);
    return JSON.stringify({ total: rs.reduce((s,r)=>s+(Number(r.score)||0),0), review: rs.filter(r=>r.status==='review').length });
  })()`);
  const applied = await cdp.eval(`(function(){
    const g = currentScoreGroup();
    const res = groupResult(g);
    const rs = mergedResults(res, g.id);
    const target = rs.find(r => r.status === 'review') || rs[0];
    const corr = correctionsFor(g.id);
    corr[target.qid] = { answer: target.studentAnswer, score: Math.max(0,(Number(target.points)||0) - 1), status: 'manual', note: '人工确认：按最终笔迹判定' };
    renderScores(); renderStats();
    const after = mergedResults(res, g.id);
    return JSON.stringify({ qid: target.qid, total: after.reduce((s,r)=>s+(Number(r.score)||0),0), manual: after.filter(r=>r.status==='manual').length, review: after.filter(r=>r.status==='review').length });
  })()`);
  console.log('人工校正前:', before);
  console.log('人工校正后:', applied);
  await cdp.shot(path.join(OUT, '05-corrected.png'));

  /* ---------- 6) 统计页（应按「份」统计，而不是按图片） ---------- */
  await cdp.eval(`document.querySelector('#gradingTabs .tab[data-tab="stats"]').click()`);
  await new Promise((r) => setTimeout(r, 400));
  const statsRows = await cdp.eval(`document.querySelectorAll('#statsBody table tbody tr').length`);
  console.log('统计成绩行数（应为答题卡份数）:', statsRows);
  await cdp.shot(path.join(OUT, '06-stats.png'));

  /* ---------- 7) 说明页：默认折叠，点击展开 ---------- */
  await cdp.eval(`document.querySelector('#gradingTabs .tab[data-tab="help"]').click()`);
  await new Promise((r) => setTimeout(r, 300));
  const helpAccordion = await cdp.eval(`(function(){
    const secs = Array.from(document.querySelectorAll('#helpBody .help-section'));
    const before = secs.filter(s=>s.open).length;
    if (secs[0]) secs[0].querySelector('summary').click();
    const after = secs.filter(s=>s.open).length;
    return { count: secs.length, before, after, title: secs[0] && secs[0].querySelector('summary').textContent };
  })()`);
  console.log('说明页折叠章节:', helpAccordion);
  if (helpAccordion.count < 5 || helpAccordion.before !== 0 || helpAccordion.after !== 1) {
    throw new Error('说明与规范应默认全部折叠，点击标题后只展开对应章节');
  }
  await cdp.shot(path.join(OUT, '07-help.png'));

  /* ---------- 8) 三大模块：切换与内容归属 ---------- */
  const moduleSwitch = await cdp.eval(`(function(){
    const tabs = Array.from(document.querySelectorAll('#moduleTabs .module-tab'));
    const names = tabs.map(t => t.dataset.module);
    const out = { names, steps: [] };
    tabs.forEach(t => {
      t.click();
      const active = Array.from(document.querySelectorAll('.module')).filter(m => m.classList.contains('active')).map(m => m.dataset.module);
      out.steps.push({ clicked: t.dataset.module, active, single: active.length === 1 });
    });
    // API 配置面板应当已经搬到「全局设置」模块
    const inGrading = !!document.querySelector('[data-module="grading"] #channelSeg');
    const inSettings = !!document.querySelector('[data-module="settings"] #channelSeg');
    return JSON.stringify(Object.assign(out, { channelPanelInGrading: inGrading, channelPanelInSettings: inSettings }));
  })()`);
  console.log('模块切换:', moduleSwitch);
  await cdp.shot(path.join(OUT, '08-modules.png'));

  // 设置页（1.3.2）：四个一级页签各含一张卡片；切过去应当只有一个面板可见、且不超一屏
  const layoutCheck = await cdp.eval(`(function(){
    document.querySelector('#moduleTabs .module-tab[data-module="settings"]').click();
    const mod = document.querySelector('.module[data-module="settings"]');
    const out = { tabs: [], view: window.innerHeight };
    ['api','look','stats','flow'].forEach(function(p){
      mod.querySelector('#settingsTabs .tab[data-tab="' + p + '"]').click();
      const active = Array.from(mod.querySelectorAll('.tab-pane')).filter(function(x){ return x.classList.contains('active') });
      const panels = Array.from(mod.querySelectorAll('.tab-pane.active .settings-grid > .panel')).map(function(x){ return x.dataset.settingsArea });
      const r = active[0] ? active[0].getBoundingClientRect() : { height: 0, width: 0 };
      out.tabs.push({ pane: p, activePanes: active.length, panels: panels, h: Math.round(r.height), w: Math.round(r.width) });
    });
    // 四个页签都必须一屏放得下（1.3.4 把流程说明页也压进来了：窄窗 851px → 524px，文字未删）
    out.distinct = out.tabs.length === 4 && out.view > 0
      && out.tabs.every(function(t){ return t.activePanes === 1 && t.panels.length === 1 && t.h > 120 && t.h <= out.view });
    return out;
  })()`);
  console.log('设置页布局:', JSON.stringify(layoutCheck));
  if (!layoutCheck.distinct) {
    throw new Error('设置页页签没有各自只显示一个面板，或某个页签超出了一屏');
  }

  /* ---------- 8a) 白天 / 夜间模式切换 ---------- */
  const themeTest = await cdp.eval(`(function(){
    const segs = Array.from(document.querySelectorAll('#themeSeg .seg-btn'));
    const out = { modes: segs.map(s => s.dataset.theme), steps: [] };
    segs.forEach(s => {
      s.click();
      out.steps.push({ mode: s.dataset.theme, dark: document.body.classList.contains('dark'), active: s.classList.contains('active'), saved: state.theme });
    });
    // 切到夜间后模块一也应该是深色
    document.querySelector('#themeSeg .seg-btn[data-theme="dark"]').click();
    const sidebarDark = getComputedStyle(document.querySelector('.sidebar')).backgroundColor;
    out.darkSidebar = sidebarDark;
    out.persisted = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}').theme;
    // 恢复白天
    document.querySelector('#themeSeg .seg-btn[data-theme="light"]').click();
    out.finalDark = document.body.classList.contains('dark');
    return JSON.stringify(out);
  })()`);
  console.log('主题切换:', themeTest);
  const accentTest = await cdp.eval(`(function(){
    const swatches = Array.from(document.querySelectorAll('#accentSwatches .accent-swatch'));
    if (swatches.length !== 7) return { count: swatches.length, ok:false };
    swatches[5].click();
    const picked = getComputedStyle(document.body).getPropertyValue('--primary').trim();
    const savedPicked = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}').accent;
    const input = document.querySelector('#cfgAccentColor');
    input.value = '#aa7a4d';
    input.dispatchEvent(new Event('input', { bubbles:true }));
    const custom = getComputedStyle(document.body).getPropertyValue('--primary').trim();
    const savedCustom = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}').accent;
    document.querySelector('#btnAccentReset').click();
    const reset = getComputedStyle(document.body).getPropertyValue('--primary').trim();
    return { count: swatches.length, picked, savedPicked, custom, savedCustom, reset, ok:true };
  })()`);
  console.log('主题色:', accentTest);
  if (!accentTest.ok || accentTest.picked !== '#557f9e' || accentTest.savedPicked !== 'blue'
    || accentTest.custom !== '#aa7a4d' || accentTest.savedCustom !== '#aa7a4d'
    || accentTest.reset !== '#3f8f78') {
    throw new Error('主题色预设、自定义取色或恢复默认未生效');
  }
  await cdp.shot(path.join(OUT, '08a-theme.png'));

  /* ---------- 8b) 助手草稿：改题号 → 应用到试卷批改 ---------- */
  await cdp.eval(`switchModule('assistant')`);
  await new Promise((r) => setTimeout(r, 300));
  const refGen = await cdp.eval(`(function(){
    state.assistant.drafts = [
      { id: 'ui-d1', qid: '16', material: '题干材料', answer: '标准答案', rubric: '第一题细则：写对要点给满分。', applied: false, createdAt: Date.now() }
    ];
    state.grading.questions = [
      { id: '16', label: '', type: 'ai', points: 10, standard: '', rubric: { text: '' } },
      { id: '17', label: '', type: 'exact', points: 5, standard: '', rubric: { text: '' } }
    ];
    state.grading.questions.forEach(ensureRubric);
    window.__seedQuestions = JSON.parse(JSON.stringify(state.grading.questions));
    renderRules(); renderAssistant();
    return JSON.stringify({
      drafts: state.assistant.drafts.length,
      hasReferenceModule: !!document.querySelector('[data-module="reference"]'),
      hasQidInput: !!document.getElementById('draftEditorModal')
    });
  })()`);
  console.log('助手草稿入口:', refGen);

  const applyRef = await cdp.eval(`(function(){
    const before = state.grading.questions.map(q => ({ id: q.id, len: (q.rubric.text || '').length }));
    const ok = applyAssistantDraft('ui-d1');
    const after = state.grading.questions.map(q => ({ id: q.id, len: (q.rubric.text || '').length, text: q.rubric.text }));
    return JSON.stringify({ ok, before, after, module: state.module });
  })()`);
  console.log('草稿应用到试卷批改:', applyRef);
  const mergeCheck = await cdp.eval(`(function(){
    const q = state.grading.questions.find(x => x.id === '16');
    const t = q.rubric.text || '';
    return JSON.stringify({ hasFirst: t.indexOf('第一题细则') >= 0, len: t.length });
  })()`);
  console.log('细则写回核对:', mergeCheck);
  await new Promise((r) => setTimeout(r, 400));
  await cdp.shot(path.join(OUT, '08c-applied.png'));

  /* ---------- 8c) 切回试卷批改 ---------- */
  await cdp.eval(`document.querySelector('#moduleTabs .module-tab[data-module="grading"]').click()`);
  await new Promise((r) => setTimeout(r, 400));
  const backToGrading = await cdp.eval(`(function(){
    return JSON.stringify({
      active: Array.from(document.querySelectorAll('.module.active')).map(m => m.dataset.module),
      runBtnVisible: !!document.querySelector('[data-module="grading"] #btnRun'),
      tabsVisible: !!document.querySelector('[data-module="grading"] #gradingTabs')
    });
  })()`);
  console.log('切回试卷批改:', backToGrading);
  await cdp.shot(path.join(OUT, '08d-back.png'));

  /* ---------- 9) 三栏答题卡：栏检测 + 分栏识别 ---------- */
  const colDetect = await cdp.eval(`(async () => {
    // 程序生成一张真正的三栏答题卡：三条竖栏，中间有明显空白沟
    const W = 1800, H = 2400;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0,0,W,H);
    ctx.fillStyle = '#111'; ctx.font = '26px sans-serif';
    const cols = [
      { x: 60,  qs: ['16.（1）光合作用', '光能转化为化学能', '要点齐全给满分'] },
      { x: 640, qs: ['16.（2）呼吸作用', '分解有机物释放能量', '（承接上一栏）'] },
      { x: 1220,qs: ['17. 反射弧', '感受器 传入神经', '神经中枢 传出神经'] }
    ];
    cols.forEach(col => {
      col.qs.forEach((t, i) => ctx.fillText(t, col.x, 120 + i * 60));
    });
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    const file = new File([blob], '三栏答题卡.png', { type: 'image/png' });
    state.files = []; state.activeFileId = null; state.corrections = {};
    await addFiles([file]);
    state.grading.questions = JSON.parse(JSON.stringify(window.__seedQuestions || []));
    renderRules();
    const f = state.files[0];
    const groups = buildGroups();
    return JSON.stringify({
      columnCount: f.columnCount,
      columnConfidence: f.columnConfidence,
      columnReason: f.columnReason,
      columnImages: (f.columnImages||[]).length,
      segments: groups[0].segments.length,
      segmentPages: groups[0].segments.map(s => s.page + '-' + s.index),
      effectiveMode: effectiveColumnMode(groups[0]),
      badge: (document.querySelector('.sheet-item .badge.page') || {}).textContent || ''
    });
  })()`);
  console.log('三栏检测:', colDetect);
  await new Promise((r) => setTimeout(r, 600));
  await cdp.shot(path.join(OUT, '09-columns.png'));

  // 用分栏模式跑一次阅卷（演示通道）
  const colGrade = await cdp.eval(`(function(){
    state.columnMode = 'segment';
    const g = buildGroups()[0];
    return JSON.stringify({ mode: effectiveColumnMode(g), segments: g.segments.length });
  })()`);
  console.log('分栏模式判定:', colGrade);

  await cdp.eval(`document.querySelector('#btnRun').click()`);
  let colStatus = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    colStatus = await cdp.eval(`(function(){
      const g = buildGroups()[0];
      const res = g && g.files[0] && g.files[0].result;
      return JSON.stringify({ running: state.running, hasResult: !!res,
        columnMode: res && res.columnMode, columnCount: res && res.columnCount,
        segmentResults: res && res.columnResults, items: res && res.results.length,
        merged: res && res.results.filter(r=>r.merged).map(r=>({qid:r.qid, frag:r.fragments, head:r.headFrom})),
        logs: res && res.logs.slice(0,4) });
    })()`);
    const s = JSON.parse(colStatus);
    if (!s.running && s.hasResult) break;
  }
  console.log('分栏阅卷结果:', colStatus);
  await cdp.shot(path.join(OUT, '09b-column-graded.png'));

  // 恢复整页模式，避免影响后续
  await cdp.eval(`state.columnMode = 'auto'; 'ok'`);

  /* ---------- 10) 答题区标注：人工圈定 → 模板 → 按区域识别 ---------- */
  await cdp.eval(`switchModule('intake'); document.querySelector('#intakeTabs .tab[data-tab="annotate"]').click()`);
  await new Promise((r) => setTimeout(r, 500));

  const annoInit = await cdp.eval(`(function(){
    return JSON.stringify({
      paneActive: !!document.querySelector('.tab-pane[data-pane="annotate"].active'),
      core: !!window.AnnotatorCore,
      sheetOptions: document.querySelectorAll('#annoSheetSel option').length,
      qRows: document.querySelectorAll('.anno-q').length,
      stageEmpty: (document.querySelector('#annoStageEmpty')||{}).textContent || '',
      overlayMatchesImg: (function(){
        const a = (document.querySelector('#annoImg')||{}).getBoundingClientRect
          ? document.querySelector('#annoImg').getBoundingClientRect() : null;
        const b = (document.querySelector('#annoOverlay')||{}).getBoundingClientRect
          ? document.querySelector('#annoOverlay').getBoundingClientRect() : null;
        if (!a || !b) return false;
        return Math.abs(a.left-b.left)<1 && Math.abs(a.top-b.top)<1 &&
               Math.abs(a.width-b.width)<1 && Math.abs(a.height-b.height)<1;
      })()
    });
  })()`);
  console.log('标注页初始状态:', annoInit);
  if (!JSON.parse(annoInit).overlayMatchesImg) {
    throw new Error('标注层与底图未严格重合，标注坐标会错位');
  }

  // 画两个框：16（两块，模拟跨栏）与 17（一块），全部用程序化鼠标事件模拟
  const annoDraw = await cdp.eval(`(function(){
    const stage = document.querySelector('#annoOverlay');
    const img = document.querySelector('#annoImg');
    if (!stage || !img) return 'no-stage';
    function drag(x1,y1,x2,y2){
      const opts = { bubbles:true, clientX:x1, clientY:y1, button:0 };
      stage.dispatchEvent(new MouseEvent('mousedown', opts));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles:true, clientX:(x1+x2)/2, clientY:(y1+y2)/2 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles:true, clientX:x2, clientY:y2 }));
      window.dispatchEvent(new MouseEvent('mouseup',   { bubbles:true, clientX:x2, clientY:y2 }));
    }
    // 每次重绘后图片矩形可能变化，画框前重新取，避免测试用旧坐标
    function box(x1,y1,x2,y2){
      const r = img.getBoundingClientRect();
      drag(r.left + r.width*x1, r.top + r.height*y1, r.left + r.width*x2, r.top + r.height*y2);
    }
    // 先选题号 16
    const rows = Array.from(document.querySelectorAll('.anno-q'));
    const q16 = rows.find(x => x.textContent.indexOf('16') === 0);
    if (!q16) return 'no-q16:' + rows.map(x=>x.textContent).join('|');
    q16.click();
    // 第 1 块：左栏底部
    box(0.05, 0.70, 0.28, 0.82);
    // 第 2 块：中栏顶部（跨栏续写）
    box(0.36, 0.06, 0.60, 0.16);
    // 切到 17 画一块
    const q17 = Array.from(document.querySelectorAll('.anno-q')).find(x => x.textContent.indexOf('17') === 0);
    if (q17) { q17.click(); box(0.66, 0.08, 0.92, 0.20); }
    const groups = buildGroups();
    const gid = groups[0].id;
    const regs = annoAllRegionsOf(groups[0]);
    return JSON.stringify({
      regionCount: regs.length,
      qids: regs.map(x=>x.qid),
      parts: regs.map(x=>x.part),
      partCounts: regs.map(x=>x.partCount),
      pages: regs.map(x=>x.page),
      boxes: document.querySelectorAll('.anno-box').length,
      tags: Array.from(document.querySelectorAll('.anno-tag')).map(t=>t.textContent),
      missing: window.AnnotatorCore.missingQids(state.grading.questions, regs),
      firstNorm: regs[0] ? {x:regs[0].x, y:regs[0].y, w:regs[0].w, h:regs[0].h} : null,
      firstNormOk: !!(regs[0] && Math.abs(regs[0].x-0.05)<0.01 && Math.abs(regs[0].y-0.70)<0.01 &&
                      Math.abs(regs[0].w-0.23)<0.01 && Math.abs(regs[0].h-0.12)<0.01)
    });
  })()`);
  console.log('画框结果:', annoDraw);
  if (!JSON.parse(annoDraw).firstNormOk) {
    throw new Error('标注框归一化坐标与鼠标画框位置不符，坐标系仍未统一');
  }

  // 手动画身份区：必须单独保存、单独裁剪，不能被当成题目答案
  const annoIdentityDraw = await cdp.eval(`(async () => {
    document.querySelector('#btnAnnoIdentity').click();
    const stage = document.querySelector('#annoOverlay');
    const img = document.querySelector('#annoImg');
    if (!stage || !img) return 'no-stage';
    function drag(x1,y1,x2,y2){
      const opts = { bubbles:true, clientX:x1, clientY:y1, button:0 };
      stage.dispatchEvent(new MouseEvent('mousedown', opts));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles:true, clientX:(x1+x2)/2, clientY:(y1+y2)/2 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles:true, clientX:x2, clientY:y2 }));
      window.dispatchEvent(new MouseEvent('mouseup',   { bubbles:true, clientX:x2, clientY:y2 }));
    }
    const r = img.getBoundingClientRect();
    drag(r.left + r.width*0.06, r.top + r.height*0.02, r.left + r.width*0.34, r.top + r.height*0.09);
    const g = buildGroups()[0];
    const regs = annoAllRegionsOf(g);
    const crop = await cropGroupRegions(g);
    const identity = regs.filter(x => x.qid === '__IDENTITY__');
    return JSON.stringify({
      identityCount: identity.length,
      questionCount: regs.filter(x => x.qid !== '__IDENTITY__').length,
      identityStat: (document.querySelector('#annoIdentityStat')||{}).textContent || '',
      tags: Array.from(document.querySelectorAll('.anno-tag')).map(t=>t.textContent),
      identityNorm: identity[0] ? {x:identity[0].x, y:identity[0].y, w:identity[0].w, h:identity[0].h} : null,
      identityNormOk: !!(identity[0] && Math.abs(identity[0].x-0.06)<0.01 && Math.abs(identity[0].y-0.02)<0.01),
      cropIdentity: (crop.identity || '').slice(0, 24),
      cropQuestionQids: crop.crops.map(c => c.region.qid),
      missing: window.AnnotatorCore.missingQids(state.grading.questions, regs)
    });
  })()`);
  console.log('手动身份区:', annoIdentityDraw);
  const identityDraw = JSON.parse(annoIdentityDraw);
  if (identityDraw.identityCount !== 1 || identityDraw.questionCount !== 3) {
    throw new Error('身份区应作为独立区域保存，且不影响已圈定的 3 块答案区');
  }
  if (!identityDraw.identityNormOk) {
    throw new Error('身份区画框坐标未与图片坐标系对齐');
  }
  if (identityDraw.tags.indexOf('身份信息区') < 0) {
    throw new Error('标注层未显示「身份信息区」标签');
  }
  if (identityDraw.cropIdentity.indexOf('data:image') < 0) {
    throw new Error('手动身份区未生成身份图片');
  }
  if (identityDraw.cropQuestionQids.indexOf('__IDENTITY__') >= 0) {
    throw new Error('身份区被误当成题目答案区域提交');
  }
  await new Promise((r) => setTimeout(r, 400));
  await cdp.shot(path.join(OUT, '10-annotate.png'));

  // 整体微调按钮已删除；保留视图缩放按钮，并确认手动拖拽仍是唯一微调方式
  const annoToolbar = await cdp.eval(`(function(){
    return JSON.stringify({
      shiftButtons: document.querySelectorAll('[data-anno-shift]').length,
      scaleButtons: document.querySelectorAll('[data-anno-scale]').length,
      zoomButtons: document.querySelectorAll('[data-stage-zoom]').length,
      dragHandler: typeof onAnnoMouseDown === 'function' && typeof onAnnoMouseMove === 'function'
    });
  })()`);
  console.log('标注工具栏:', annoToolbar);
  const tool = JSON.parse(annoToolbar);
  if (tool.shiftButtons !== 0 || tool.scaleButtons !== 0) throw new Error('整体微调按钮未删除干净');
  if (tool.zoomButtons < 3 || !tool.dragHandler) throw new Error('视图缩放或手动拖拽能力被误删');

  // 存为模板并套用到全部卡
  const annoTpl = await cdp.eval(`(function(){
    document.querySelector('#annoTplName').value = '三栏数学卷';
    document.querySelector('#btnAnnoSaveTpl').click();
    const tpls = state.templates;
    const persisted = JSON.parse(localStorage.getItem('answer-sheet-grader.templates.v1') || '[]');
    // 再造一份卡，套用模板
    return JSON.stringify({
      inMemory: tpls.map(t=>({name:t.name, regions:t.regions.length,
        identityCount:t.regions.filter(r=>r.qid === '__IDENTITY__').length,
        pages:t.regions.map(r=>r.page)})),
      persisted: persisted.length,
      selected: state.annotate.templateId === (tpls[0]||{}).id,
      tplName: (document.querySelector('#annoTemplateSel')||{}).value
    });
  })()`);
  console.log('模板保存:', annoTpl);
  if (!JSON.parse(annoTpl).inMemory.some(t => t.identityCount === 1)) {
    throw new Error('模板未包含手动圈定的身份信息区');
  }

  const annoApply = await cdp.eval(`(function(){
    document.querySelector('#btnAnnoApplyAll').click();
    const groups = buildGroups();
    return JSON.stringify({
      groups: groups.length,
      regionCounts: groups.map(g => annoAllRegionsOf(g).length),
      identityCounts: groups.map(g => annoAllRegionsOf(g).filter(r => r.qid === '__IDENTITY__').length)
    });
  })()`);
  console.log('模板套用:', annoApply);
  if (!JSON.parse(annoApply).identityCounts.every(n => n === 1)) {
    throw new Error('模板套用后，部分答题卡缺少身份信息区');
  }

  // 按区域识别跑一次阅卷（演示通道）
  const regionGrade = await cdp.eval(`(function(){
    state.columnMode = 'region';
    document.querySelector('#cfgColumnMode').value = 'region';
    return JSON.stringify({ mode: effectiveColumnMode(buildGroups()[0]) });
  })()`);
  console.log('区域模式判定:', regionGrade);

  await cdp.eval(`document.querySelector('#btnRun').click()`);
  let regionStatus = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    regionStatus = await cdp.eval(`(function(){
      const g = buildGroups()[0];
      const res = g && g.files[0] && g.files[0].result;
      return JSON.stringify({ running: state.running, hasResult: !!res,
        columnMode: res && res.columnMode, columnCount: res && res.columnCount,
        grade: res && res.grade, className: res && res.className, studentName: res && res.studentName,
        regionResults: res && res.regionResults,
        items: res && res.results.length,
        qids: res && res.results.map(r=>r.qid),
        merged: res && res.results.filter(r=>r.merged).map(r=>({qid:r.qid, frag:r.fragments})),
        logs: res && res.logs.slice(0,4) });
    })()`);
    const s = JSON.parse(regionStatus);
    if (!s.running && s.hasResult) break;
  }
  console.log('区域识别阅卷结果:', regionStatus);
  const regionIdentity = JSON.parse(regionStatus);
  if (regionIdentity.grade !== '高三' || regionIdentity.className !== '5班' ||
      regionIdentity.studentName !== '演示学生') {
    throw new Error('区域模式未识别到年级/班级/姓名');
  }
  await new Promise((r) => setTimeout(r, 400));
  await cdp.shot(path.join(OUT, '10b-region-graded.png'));

  // 回到"评阅情况"看区域模式的展示（cards 已迁入试卷批改）
  await cdp.eval(`switchModule('grading'); document.querySelector('#gradingTabs .tab[data-tab="cards"]').click()`);
  await new Promise((r) => setTimeout(r, 400));
  await cdp.shot(path.join(OUT, '10c-region-ocr.png'));

  await cdp.eval(`state.columnMode = 'auto'; 'ok'`);

  /* ---------- 11) 故障回归：标注持久化 + 重传后按稳定键找回 ---------- */
  const persistCheck = await cdp.eval(`(function(){
    const g = buildGroups()[0];
    const key = annoKeyOf(g);
    const stored = JSON.parse(localStorage.getItem('answer-sheet-grader.annotations.v1') || '{}');
    return JSON.stringify({
      key: key,
      storedKeys: Object.keys(stored),
      hasRegions: (stored[key] || {})['1'] ? stored[key]['1'].length : 0
    });
  })()`);
  console.log('标注持久化:', persistCheck);

  // 模拟刷新页面：重新加载后逐卡标注应仍在
  await cdp.eval(`location.reload()`);
  await new Promise((r) => setTimeout(r, 2500));
  const afterReload = await cdp.eval(`(function(){
    // 刷新后图片列表为空（浏览器内存），重新导入同名文件验证标注找回
    return JSON.stringify({
      storedKeys: Object.keys(state.annotate.byGroup),
      count: Object.keys(state.annotate.byGroup).reduce((s,k)=>s+Object.keys(state.annotate.byGroup[k]).reduce((t,p)=>t+state.annotate.byGroup[k][p].length,0),0)
    });
  })()`);
  console.log('刷新后标注恢复:', afterReload);

  /* ---------- 12) 故障回归：原图缺失的五处常驻提示 ---------- */
  const sourceWarn = await cdp.eval(`(async () => {
    // 上传一张图，再手动抹掉 sourceFile，模拟"刷新后原图丢失"
    const c = document.createElement('canvas'); c.width=600; c.height=800;
    const ctx=c.getContext('2d'); ctx.fillStyle='#fff'; ctx.fillRect(0,0,600,800);
    ctx.fillStyle='#000'; ctx.font='24px sans-serif'; ctx.fillText('1. 测试', 40, 80);
    const blob = await new Promise(r => c.toBlob(r,'image/png'));
    state.files=[]; state.activeFileId=null;
    await addFiles([new File([blob],'原图测试.png',{type:'image/png'})]);
    // 模拟刷新后丢失原图
    state.files[0].sourceFile = null;
    renderSheetList(); renderAnnotate();
    const before = {
      chip: !document.querySelector('#sourceChip').hidden,
      chipText: document.querySelector('#sourceChipText').textContent,
      run: !document.querySelector('#sourceNotice').hidden,
      gallery: !document.querySelector('#sourceNoticeGallery').hidden,
      cards: !document.querySelector('#sourceNoticeCards').hidden,
      anno: !document.querySelector('#sourceNoticeAnno').hidden,
      badge: !!document.querySelector('.badge.missing-src'),
      action: !document.querySelector('#sourceActionRow').hidden
    };
    // 恢复原图后提示应全部消失
    state.files[0].sourceFile = new File([blob],'原图测试.png',{type:'image/png'});
    renderSheetList(); renderAnnotate();
    const after = {
      chip: !document.querySelector('#sourceChip').hidden,
      run: !document.querySelector('#sourceNotice').hidden,
      gallery: !document.querySelector('#sourceNoticeGallery').hidden,
      cards: !document.querySelector('#sourceNoticeCards').hidden,
      anno: !document.querySelector('#sourceNoticeAnno').hidden,
      badge: !!document.querySelector('.badge.missing-src'),
      action: !document.querySelector('#sourceActionRow').hidden
    };
    return JSON.stringify({ before, after });
  })()`);
  console.log('原图缺失常驻提示:', sourceWarn);

  /* ---------- 13) 文科材料题：同族共享、两处输入、提示词依据 ---------- */
  const materialUi = await cdp.eval(`(function(){
    state.grading.materials = { '16': '材料一：汉代佣书业兴起。' };
    state.grading.questions = [
      { id:'16（1）', label:'', type:'ai', points:6, standard:'', rubric:{ text:'概括背景' } },
      { id:'16（2）', label:'', type:'ai', points:7, standard:'', rubric:{ text:'概括影响' } }
    ];
    renderRules();
    const groupBtn = document.querySelector('#rulesBody .rule-group-row');
    const groupLabel = groupBtn && groupBtn.querySelector('.rule-group-title').textContent;
    if (groupBtn) groupBtn.click();
    const blocks = Array.from(document.querySelectorAll('#questionEditorModal .rule-material'));
    const first = blocks[0];
    const ta = first && first.querySelector('textarea');
    const ruleLabel = first && first.querySelector('.rule-material-title');
    const before = ta ? ta.value : '';
    if (ta) {
      ta.value = '材料一：汉代佣书业兴起（已修改）。';
      ta.dispatchEvent(new Event('input', { bubbles:true }));
    }
    const groupBadge = groupBtn && groupBtn.querySelector('.rule-group-status').textContent;
    const persisted = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}');
    closeQuestionEditor();

    return JSON.stringify({
      ruleBlocks: blocks.length,
      ruleLabel: ruleLabel ? ruleLabel.textContent : '',
      groupLabel: groupLabel || '',
      groupBadge: groupBadge || '',
      before,
      after: state.grading.materials['16'],
      persisted: persisted.grading && persisted.grading.materials ? persisted.grading.materials['16'] : '',
      sharedBase: materialBaseOf('16（2）'),
      materialValue: materialValueOf('16')
    });
  })()`);
  console.log('文科材料题:', materialUi);
  const mat = JSON.parse(materialUi);
  if (mat.ruleBlocks !== 1) {
    throw new Error('同一大题的材料输入框应只渲染一次');
  }
  if (!mat.ruleLabel.includes('16（1）') || !mat.ruleLabel.includes('16（2）')) {
    throw new Error('材料输入框未标明同族小题共用关系');
  }
  if (mat.after.indexOf('已修改') < 0 || mat.persisted.indexOf('已修改') < 0) {
    throw new Error('材料修改未写回状态或 localStorage');
  }
  if (mat.sharedBase !== '16' || mat.materialValue.indexOf('已修改') < 0) {
    throw new Error('小题未继承同一大题材料，或前端未取到最新材料值');
  }

  /* ---------- 14) 机读卡：三栏布局采样框 + 分科呈现（客观题不覆盖主观题） ---------- */
  const omrCheck = await cdp.eval(`(async () => {
    switchModule('intake');
    document.querySelector('#intakeTabs .tab[data-tab="omr"]').click();
    await new Promise(r => setTimeout(r, 300));

    // 8 选项（A—H）可在界面选择并真正写回状态
    const optSel = document.querySelector('#omrOptCount');
    const hasGOption = Array.from(optSel.options).some(o => o.value === '7' && o.textContent.indexOf('A—G') >= 0);
    const hasHOption = Array.from(optSel.options).some(o => o.value === '8' && o.textContent.indexOf('A—H') >= 0);
    optSel.value = '7';
    optSel.dispatchEvent(new Event('change', { bubbles: true }));
    const sevenApplied = state.omr.optionCount === 7 && OmrCore.optionLetters(7).length === 7;
    optSel.value = '8';
    optSel.dispatchEvent(new Event('change', { bubbles: true }));
    const eightApplied = state.omr.optionCount === 8 && OmrCore.optionLetters(8).length === 8
      && OmrCore.optionLetters(8)[7] === 'H';
    optSel.value = '4';
    optSel.dispatchEvent(new Event('change', { bubbles: true }));

    // 用「单栏5题」布局生成模拟卡：每题一行，4 个选项横向排列，按采样框中心涂黑
    const canvas = document.createElement('canvas');
    canvas.width = 900; canvas.height = 1200;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 900, 1200);
    const gx = 0.1, gy = 0.2, gw = 0.8, gh = 0.5;
    const qn = 5, optN = 4;
    const answers = ['A','B','C','D','A'];
    const layout = { columns: 1, rowsPerColumn: 5, labelRatio: 0.22, topSkip: 0, bottomSkip: 0 };
    const colW = gw * 900, rowH = gh * 1200 / 5;
    const optStart = gx * 900 + colW * layout.labelRatio;
    const cellW = colW * (1 - layout.labelRatio) / optN;
    for (let i = 0; i < qn; i++) {
      for (let j = 0; j < optN; j++) {
        const x0 = optStart + j * cellW, y0 = gy * 1200 + i * rowH;
        if (answers[i] === 'ABCD'[j]) {
          ctx.fillStyle = '#111111';
          ctx.fillRect(x0 + cellW*0.15, y0 + rowH*0.15, cellW*0.7, rowH*0.7);
        }
      }
    }
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    state.files = []; state.activeFileId = null;
    await addFiles([new File([blob], '机读卡测试.png', { type:'image/png' })]);

    // 先给这份卡一份已有的主观题结果（模拟已经做过主观题阅卷）
    const subjResult = {
      columnMode: 'page', source: 'ai', status: 'done',
      results: [{ qid:'16', type:'ai', category:'subjective', label:'主观题',
        points:10, maxScore:10, score:5, status:'review', reviewReasons:['低置信度'],
        studentAnswer:'材料概括题作答', standard:'按要点给分', reason:'人工确认',
        confidence:0.5, breakdown:null, deduction:null }],
      total:5, fullScore:10, counts:{ total:1, correct:0, wrong:0, review:1 },
      wrong:[], review:['16'], studentName:'演示学生', grade:'高三', className:'5班', logs:[]
    };
    state.files[0].result = subjResult;
    state.files[0].status = 'done';

    // 配置机读：单栏版式 + 5 题 + 自定义分值
    document.querySelector('#omrQCount').value = '5';
    document.querySelector('#omrOptCount').value = '4';
    const preset = document.querySelector('#omrLayoutPreset');
    preset.value = 'columns1';
    preset.dispatchEvent(new Event('change', { bubbles:true }));
    const akInput = document.querySelector('#omrAnswerKey');
    akInput.value = '1.A 2.B 3.C 4.D 5.A';
    akInput.dispatchEvent(new Event('input', { bubbles: true }));
    state.omr.questionCount = 5;
    state.omr.optionCount = 4;
    state.omr.scores = [2,3,2,3,2];
    state.omr.layout = layout;
    state.omr.grid = null;
    renderOmr();

    const overlay = document.querySelector('#omrOverlay');
    const img = document.querySelector('#omrImg');
    const r = img.getBoundingClientRect();
    function drag(x1,y1,x2,y2){
      overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles:true, clientX:x1, clientY:y1, button:0 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles:true, clientX:(x1+x2)/2, clientY:(y1+y2)/2 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles:true, clientX:x2, clientY:y2 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles:true, clientX:x2, clientY:y2 }));
    }
    // 框选后弹窗：默认题数应等于剩余题数、默认选项数继承全局，确认后才真正追加区域。
    function confirmRegion(q, c, oc){
      const modal = document.querySelector('#omrRegionModal');
      if (!modal || modal.hidden) return false;
      document.querySelector('#omrRegionQCount').value = String(q);
      document.querySelector('#omrRegionColumns').value = String(c);
      if (oc) document.querySelector('#omrRegionOptCount').value = String(oc);
      document.querySelector('#btnOmrRegionConfirm').click();
      return true;
    }
    const firstPrompt = (function(){
      drag(r.left + r.width*gx, r.top + r.height*gy, r.left + r.width*(gx+gw), r.top + r.height*(gy+gh));
      const modal = document.querySelector('#omrRegionModal');
      const opened = modal && !modal.hidden;
      const defaultQ = document.querySelector('#omrRegionQCount').value;
      const defaultOpt = document.querySelector('#omrRegionOptCount').value;
      const modalText = modal.textContent;
      const hasVerticalWord = modalText.indexOf('纵栏') >= 0 && modalText.indexOf('横排') < 0;
      const cancelled = (function(){
        // 取消不该写入任何区域，便于验证弹窗是真拦截而不是走过场。
        const n = state.omr.regions.length;
        document.querySelector('#btnOmrRegionCancel').click();
        return state.omr.regions.length === n;
      })();
      drag(r.left + r.width*gx, r.top + r.height*gy, r.left + r.width*(gx+gw), r.top + r.height*(gy+gh));
      confirmRegion(3, 1);
      const firstOpt = state.omr.regions[0] && state.omr.regions[0].optionCount;
      return { opened: !!opened, defaultQ: defaultQ, defaultOpt: defaultOpt,
        hasVerticalWord: hasVerticalWord, firstOpt: firstOpt, cancelled: cancelled };
    })();

    // 多区域：第二块按框选顺序追加，题号自动分段；删除上一块后恢复单块。
    const multiRegion = (function(){
      const before = state.omr.regions.length;
      drag(r.left + r.width*0.1, r.top + r.height*0.74, r.left + r.width*0.9, r.top + r.height*0.94);
      const secondPrompt = !document.querySelector('#omrRegionModal').hidden;
      // 第二块单独设为 8 选项（A—H），与第一块的 4 选项不同，验证每块独立。
      confirmRegion(2, 1, 8);
      const after = state.omr.regions.length;
      const stat = (document.querySelector('#omrGridStat')||{}).textContent || '';
      const ranges = omrBlockRanges().map(x => x.start + '-' + (x.start + x.count - 1));
      const perBlockOpt = state.omr.regions.map(x => x.optionCount).join(',');
      const rangesOpt = omrBlockRanges().map(x => x.optionCount).join(',');
      // 各块合计与总题数不符时顶部标红；改回一致后隐藏。
      state.omr.questionCount = 4; renderOmrOverlay();
      const warnNode = document.querySelector('#omrCountWarn');
      const warnShown = warnNode && !warnNode.hidden;
      const warnText = (warnNode && warnNode.textContent) || '';
      state.omr.questionCount = 5; renderOmrOverlay();
      const warnHidden = warnNode && warnNode.hidden;
      document.querySelector('#btnOmrUndoRegion').click();
      // 点已框区域可重设：把剩下的第一块从 3 题改为 5 题，供后续采样识别。
      const box = document.querySelector('#omrOverlay .omr-grid-box');
      const boxPrompt = !!box;
      if (box) box.click();
      const resetPrompt = !document.querySelector('#omrRegionModal').hidden;
      if (resetPrompt) confirmRegion(5, 1);
      return { before: before, after: after, stat: stat, ranges: ranges, restored: state.omr.regions.length,
        perBlockOpt: perBlockOpt, rangesOpt: rangesOpt,
        secondPrompt: secondPrompt, warnShown: !!warnShown, warnText: warnText,
        warnHidden: !!warnHidden, boxPrompt: boxPrompt, resetPrompt: resetPrompt,
        finalCount: state.omr.regions[0] && state.omr.regions[0].questionCount };
    })();

    // 多选规则：行内按钮打开二级选框，可切换为「多选·部分」并设置参数。
    const ruleUi = (function(){
      const btn = document.querySelector('.omr-rule-btn');
      if (!btn) return { opened:false };
      btn.click();
      const opened = !document.querySelector('#omrRulePopover').hidden;
      const partial = Array.from(document.querySelectorAll('#omrRulePopover .ui-popover-item'))
        .find(b => b.textContent.indexOf('部分') >= 0);
      if (partial) partial.click();
      const mode = state.omr.rules[0].mode;
      const hasInputs = document.querySelectorAll('#omrRulePopover input').length;
      state.omr.rules[0].mode = 'single';
      closeOmrRulePopover();
      renderOmrScores();
      return { opened: opened, mode: mode, hasInputs: hasInputs, restored: state.omr.rules[0].mode };
    })();

    const sampleBoxes = document.querySelectorAll('#omrSampleOverlay .omr-sample-box').length;
    await runOmr();

    const g = buildGroups()[0];
    const objRes = g && g.files[0] && g.files[0].omrResult;
    const subjStill = g && g.files[0] && g.files[0].result;
    const combined = combinedResults(g);
    const summary = scoreSummary(combined);
    const rows = Array.from(document.querySelectorAll('#scoreBody tr'));
    const cards = Array.from(document.querySelectorAll('#scoreCards .score-card')).map(c => c.textContent);
    return JSON.stringify({
      grid: state.omr.grid,
      qCount: document.querySelectorAll('#omrScores .omr-score-row').length,
      sampleBoxes,
      firstPrompt, multiRegion, ruleUi,
      hasGOption, sevenApplied, hasHOption, eightApplied,
      mode: objRes && objRes.columnMode,
      total: objRes && objRes.total,
      fullScore: objRes && objRes.fullScore,
      counts: objRes && objRes.counts,
      answers: objRes && objRes.results.map(x => x.studentAnswer),
      subjKept: !!(subjStill && subjStill.results && subjStill.results[0].qid === '16'),
      subjScore: summary.subjective.score, subjFull: summary.subjective.full,
      objScore: summary.objective.score, objFull: summary.objective.full,
      totalScore: summary.total.score, totalFull: summary.total.full,
      combinedCount: combined.length,
      scoreRows: rows.length,
      hasObjBadge: !!document.querySelector('#scoreBody .badge.obj'),
      hasSubjBadge: !!document.querySelector('#scoreBody .badge.subj'),
      cards,
      notice: (document.querySelector('#omrNotice')||{}).textContent || ''
    });
  })()`);
  console.log('机读卡批改+分科:', omrCheck);
  const omr = JSON.parse(omrCheck);
  if (!omr.hasGOption || !omr.sevenApplied || !omr.hasHOption || !omr.eightApplied) {
    throw new Error('8 选项（A—H）未在界面生效');
  }
  if (omr.multiRegion.before !== 1 || omr.multiRegion.after !== 2 || omr.multiRegion.ranges.length !== 2
    || omr.multiRegion.ranges.join('/') !== '1-3/4-5' || omr.multiRegion.restored !== 1) {
    throw new Error('多区域框选、题号分段或删除上一块失败：' + JSON.stringify(omr.multiRegion));
  }
  if (!omr.firstPrompt.opened || omr.firstPrompt.defaultQ !== '5' || !omr.firstPrompt.cancelled) {
    throw new Error('框选弹窗未拦截或默认值不对：' + JSON.stringify(omr.firstPrompt));
  }
  if (omr.firstPrompt.defaultOpt !== '4' || omr.firstPrompt.firstOpt !== 4
    || !omr.firstPrompt.hasVerticalWord) {
    throw new Error('弹窗选项数未继承全局或纵栏文案缺失：' + JSON.stringify(omr.firstPrompt));
  }
  if (omr.multiRegion.perBlockOpt !== '4,8' || omr.multiRegion.rangesOpt !== '4,8'
    || omr.multiRegion.stat.indexOf('4选项') < 0 || omr.multiRegion.stat.indexOf('8选项') < 0) {
    throw new Error('每块独立选项数未生效：' + JSON.stringify(omr.multiRegion));
  }
  if (!omr.multiRegion.secondPrompt || !omr.multiRegion.warnShown
    || omr.multiRegion.warnText.indexOf('多 1 题') < 0 || !omr.multiRegion.warnHidden
    || !omr.multiRegion.boxPrompt || !omr.multiRegion.resetPrompt || omr.multiRegion.finalCount !== 5) {
    throw new Error('题数标红或点区域重设失败：' + JSON.stringify(omr.multiRegion));
  }
  if (!omr.ruleUi.opened || omr.ruleUi.mode !== 'partial' || omr.ruleUi.hasInputs < 3 || omr.ruleUi.restored !== 'single') {
    throw new Error('多选判分规则弹层未生效：' + JSON.stringify(omr.ruleUi));
  }
  if (omr.qCount !== 5) throw new Error('题目数量自定义未生效');
  if (!omr.grid || Math.abs(omr.grid.x - 0.1) > 0.02 || Math.abs(omr.grid.w - 0.8) > 0.02) {
    throw new Error('填涂区框选坐标不正确');
  }
  if (omr.sampleBoxes !== 20) throw new Error('采样框数量应为 5题×4选项=20，实际 ' + omr.sampleBoxes);
  if (omr.mode !== 'omr' || omr.fullScore !== 12 || omr.total !== 12) {
    throw new Error('机读批改未按自定义分值计分');
  }
  if (omr.answers.join('') !== 'ABCDA' || omr.counts.correct !== 5) {
    throw new Error('填涂点识别结果不正确：' + omr.answers.join(''));
  }
  if (!omr.subjKept) throw new Error('机读批改覆盖了主观题结果');
  if (omr.objScore !== 12 || omr.objFull !== 12) throw new Error('客观题分科统计错误');
  if (omr.subjScore !== 5 || omr.subjFull !== 10) throw new Error('主观题分科统计错误');
  if (omr.totalScore !== 17 || omr.totalFull !== 22) throw new Error('总分应为客观12+主观5=17/22，实际 ' + omr.totalScore + '/' + omr.totalFull);
  if (omr.combinedCount !== 6) throw new Error('评分表应含 5 客观 + 1 主观 = 6 题');
  if (omr.scoreRows !== 6) throw new Error('机读结果未与主观题一起写入评分结果表');
  if (!omr.hasObjBadge || !omr.hasSubjBadge) throw new Error('评分表缺少客观/主观来源标识');
  const cardText = omr.cards.join(' | ');
  if (cardText.indexOf('客观题') < 0 || cardText.indexOf('主观题') < 0 || cardText.indexOf('总分') < 0) {
    throw new Error('评分卡缺少分科呈现：' + cardText);
  }

  /* ---------- 15) Excel 导出：班级成绩登记表（横向宽表） ---------- */
  const excelCheck = await cdp.eval(`(async () => {
    let captured = null, capturedName = '';
    const origDownload = window.download;
    window.download = function (filename, content) { capturedName = filename; captured = content; };
    exportExcel();
    window.download = origDownload;
    if (!captured) return { error: '未捕获到导出内容' };
    const bytes = captured instanceof Uint8Array ? captured : new Uint8Array(captured);
    return { name: capturedName, size: bytes.length, bytes: Array.from(bytes) };
  })()`);
  const excel = excelCheck;
  if (excel.error) throw new Error('Excel 导出失败：' + excel.error);
  if (!/\.xlsx$/.test(excel.name)) throw new Error('导出文件名不是 xlsx：' + excel.name);
  const tmpXlsx = require('path').join(require('os').tmpdir(), 'asg_export_check.xlsx');
  fs.writeFileSync(tmpXlsx, Buffer.from(excel.bytes));
  console.log('Excel 导出:', JSON.stringify({ name: excel.name, size: excel.size, saved: tmpXlsx }));
  const { execFileSync } = require('child_process');
  const pyCode = [
    'import openpyxl,json,sys',
    'wb=openpyxl.load_workbook(sys.argv[1])',
    'd={"sheets":wb.sheetnames}',
    'd["rows"]=[list(r) for r in wb["Table"].iter_rows(values_only=True)]',
    'c=wb["Table"]["A1"]',
    'd["style"]={"font":c.font.name,"size":c.font.sz,"halign":c.alignment.horizontal,',
    '  "valign":c.alignment.vertical,"border":c.border.left.style}',
    'print(json.dumps(d,ensure_ascii=False))'
  ].join('\n');
  const parsed = JSON.parse(execFileSync('python', ['-c', pyCode, tmpXlsx], { encoding: 'utf8' }));
  const xrows = parsed.rows;
  console.log('Excel 表头/数据:', JSON.stringify(xrows));
  console.log('Excel 样式:', JSON.stringify(parsed.style));
  if (parsed.sheets.length !== 1 || parsed.sheets[0] !== 'Table') {
    throw new Error('应只有一张 Table 工作表：' + JSON.stringify(parsed.sheets));
  }
  // 表头：班级|姓名|客观|主观|总分|1|2|3|4|5|16（客观5题+主观1题）
  const header = xrows[0];
  if (header.slice(0, 5).join('|') !== '班级|姓名|客观|主观|总分') {
    throw new Error('登记表前五列不符：' + header.slice(0, 5).join('|'));
  }
  if (header.slice(5).join('|') !== '1|2|3|4|5|16') {
    throw new Error('题号列不符（应为 1|2|3|4|5|16）：' + header.slice(5).join('|'));
  }
  const row = xrows[1];
  if (row[0] !== 5) throw new Error('班级应提取数字 5，实际 ' + row[0]);
  if (String(row[1]).indexOf('演示学生') < 0) throw new Error('姓名应来自身份区识别：' + row[1]);
  if (row[2] !== 12 || row[3] !== 5 || row[4] !== 17) {
    throw new Error('客观/主观/总分应为 12/5/17，实际 ' + row[2] + '/' + row[3] + '/' + row[4]);
  }
  // 客观题全对 → 空格；主观题 qid=16 → 得分 5
  const cells = row.slice(5);
  if (cells.slice(0, 5).some((c) => c !== ' ')) {
    throw new Error('客观题答对应留空格：' + JSON.stringify(cells.slice(0, 5)));
  }
  if (cells[5] !== 5) throw new Error('主观题 16 应填得分 5，实际 ' + cells[5]);
  // 样式对齐示例：等线10、居中、四周细边框
  if (parsed.style.font !== '等线' || parsed.style.size !== 10 ||
      parsed.style.halign !== 'center' || parsed.style.valign !== 'center' ||
      parsed.style.border !== 'thin') {
    throw new Error('样式应为等线10/居中/细边框，实际 ' + JSON.stringify(parsed.style));
  }
  fs.unlinkSync(tmpXlsx);

  /* ---------- 16) 答卷导入文件夹视图：点击仅选中高亮，不提供直达评阅按钮 ---------- */
  const galleryCheck = await cdp.eval(`(async () => {
    const savedFiles = state.files.slice();
    const savedActive = state.activeFileId;
    // 保证至少两张卡，便于验证"仅选中高亮"
    if (state.files.length < 2) {
      const base = state.files[0] || { name: '占位.png', dataUrl: '', thumb: '' };
      state.files = [
        Object.assign({}, base, { id: 'gal-a', name: '甲.png' }),
        Object.assign({}, base, { id: 'gal-b', name: '乙.png' })
      ];
    }
    state.activeFileId = state.files[0].id;
    renderSheetList();
    switchModule('intake');
    document.querySelector('#intakeTabs .tab[data-tab="gallery"]').click();
    await new Promise(r => setTimeout(r, 200));
    const qidBtn = document.querySelector('#btnQidDetect');
    const qidBtnStyle = qidBtn ? getComputedStyle(qidBtn) : null;
    const cardsBefore = document.querySelectorAll('#intakeGallery .gallery-file').length;
    const names = Array.from(document.querySelectorAll('#intakeGallery .gallery-file-name'), (n) => n.textContent);
    const second = document.querySelectorAll('#intakeGallery .gallery-file')[1];
    if (!second) return JSON.stringify({ error: '文件夹列表不足两项', cardsBefore });
    second.click();
    await new Promise(r => setTimeout(r, 120));
    const afterSelect = {
      module: state.module,
      activeId: state.activeFileId,
      selectedCards: document.querySelectorAll('#intakeGallery .gallery-file.active').length,
      selectedName: (document.querySelector('#intakeGallery .gallery-file.active .gallery-file-name') || {}).textContent,
      modalHidden: document.querySelector('#galleryImageModal').hidden
    };
    state.files = savedFiles;
    state.activeFileId = savedActive;
    renderSheetList();
    return JSON.stringify({
      cardsBefore, names, afterSelect,
      reviewBtnMissing: !document.querySelector('#btnGalleryToReview'),
      qidBtnClass: qidBtn ? qidBtn.className : '',
      qidBtnColor: qidBtnStyle ? qidBtnStyle.backgroundColor : ''
    });
  })()`);
  const gallery = JSON.parse(galleryCheck);
  console.log('答卷导入文件夹视图:', JSON.stringify(gallery));
  if (gallery.error) throw new Error('文件夹视图验证失败：' + gallery.error);
  if (gallery.cardsBefore < 2 || gallery.names.length !== gallery.cardsBefore) {
    throw new Error('文件夹视图未列出全部文件：' + galleryCheck);
  }
  if (gallery.afterSelect.module !== 'intake' || gallery.afterSelect.selectedCards !== 1 ||
      gallery.afterSelect.activeId !== 'gal-b' || gallery.afterSelect.selectedName !== '乙.png' ||
      gallery.afterSelect.modalHidden !== true) {
    throw new Error('点击文件名应仅选中高亮、不跳模块也不打开图像：' + JSON.stringify(gallery.afterSelect));
  }
  if (!gallery.reviewBtnMissing) {
    throw new Error('答卷导入区不应保留“去评阅”按钮');
  }
  if (!gallery.qidBtnClass.includes('btn-next') || gallery.qidBtnColor === 'rgba(0, 0, 0, 0)'
      || gallery.qidBtnColor === 'rgb(255, 255, 255)') {
    throw new Error('识别题号按钮未应用醒目样式：' + JSON.stringify(gallery));
  }

  /* ---------- 19) 分科题数统计 + 复核门禁已移除（只留提示） ---------- */
  const reviewSeed = JSON.parse(await cdp.eval(`(function(){
    // 当前流程只剩一份已阅卷答卷，克隆一份用于验证统计卡片。
    let groups = doneGroups();
    if (groups.length < 2 && groups[0] && groups[0].files[0]) {
      const base = groups[0].files[0];
      const clone = Object.assign({}, base, {
        id: 'review-test-b-' + Date.now(),
        name: '提示测试-2.png',
        continuation: false
      });
      if (base.result) clone.result = JSON.parse(JSON.stringify(base.result));
      if (base.omrResult) clone.omrResult = JSON.parse(JSON.stringify(base.omrResult));
      state.files.push(clone);
      groups = doneGroups();
    }
    let seeded = 0;
    groups.forEach((g) => {
      const subj = groupResult(g);
      if (subj && Array.isArray(subj.results) && subj.results.length) {
        // 模拟历史归档数据：旧 status:'review' + reviewReasons 应能兼容展示为提示
        subj.results[0].status = 'review';
        subj.results[0].reviewReasons = ['测试-历史复核原因'];
        seeded++;
      }
      const obj = groupOmrResult(g);
      if (obj && Array.isArray(obj.results) && obj.results.length) {
        obj.results[0].infoNotes = ['测试-客观题提示'];
        seeded++;
      }
    });
    renderScores();
    return JSON.stringify({
      groups: groups.length,
      seeded,
      labels: Array.from(document.querySelectorAll('#scoreCards .k')).map(e => e.textContent.trim()),
      markBtnGone: !document.querySelector('#btnMarkThisReviewed') && !document.querySelector('#btnMarkAllReviewed'),
      noteRows: Array.from(document.querySelectorAll('#scoreBody .ocr-info-note')).map(e => e.textContent)
    });
  })()`));
  console.log('提示统计初始状态:', JSON.stringify(reviewSeed));
  if (reviewSeed.groups < 2 || reviewSeed.seeded < 3) throw new Error('测试数据不足以验证提示展示');
  ['客观题得分题数', '主观题得分题数', '客观题未得分题数', '主观题未得分题数'].forEach((label) => {
    if (reviewSeed.labels.indexOf(label) < 0) throw new Error('缺少统计卡片：' + label);
  });
  if (!reviewSeed.markBtnGone) throw new Error('复核按钮应已移除');
  if (!reviewSeed.noteRows.some(t => t.indexOf('测试-历史复核原因') >= 0)) {
    throw new Error('历史 reviewReasons 未兼容展示为提示行');
  }
  await cdp.eval(`(function(){
    document.querySelector('#gradingTabs .tab[data-tab="scores"]').click();
    const body = document.querySelector('.module[data-module="grading"] .module-body');
    if (body) body.scrollTop = 0;
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 300));
  await cdp.shot(path.join(OUT, '19-reviewed.png'));

  const tipState = JSON.parse(await cdp.eval(`(function(){
    const tip = document.querySelector('.module[data-module="grading"] .info-tip');
    if (!tip) return JSON.stringify({ ok: false, reason: 'grading 模块缺少 info-tip' });
    showInfoTip(tip);
    const layer = document.querySelector('#infoTipLayer');
    const result = {
      ok: !layer.hidden && layer.textContent === tip.dataset.tip && tip.getAttribute('aria-expanded') === 'true',
      textLen: layer.textContent.length,
      width: Math.round(layer.getBoundingClientRect().width),
      staticHints: document.querySelectorAll('.module .hint, .module .sub-hint').length
    };
    hideInfoTip(true);
    return JSON.stringify(result);
  })()`));
  console.log('触发式说明卡片:', JSON.stringify(tipState));
  if (!tipState.ok) throw new Error('悬停提示卡片未正确显示');
  if (tipState.staticHints > 0) throw new Error('仍有常驻说明未精简：' + tipState.staticHints);

  console.log('\n页面错误:', errors.length ? errors : '无');
  process.exit(0);
})().catch((e) => { console.error('验证失败:', e.message); process.exit(1); });
