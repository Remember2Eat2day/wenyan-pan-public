'use strict';

/**
 * 助手细则草稿分值基准的真实浏览器验证（可选）。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5215
 *   msedge --headless=new --remote-debugging-port=9352 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-rubric-points-profile http://127.0.0.1:5215/
 *   CDP_PORT=9352 APP_URL=http://127.0.0.1:5215/ node test/assistant-rubric-points-check.js
 *
 * 覆盖：题目清单已录分值 → assistantReferenceSource 产出的 questions[].points 必须等于
 *       真实分值（此前 bug 为硬编码 2）；清单没有的题回退 2；题号族兜底匹配；
 *       applyAssistantDraft 对「细则总分 ≠ 题目满分」弹 confirm（取消则不写回）。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9352);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5215/';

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
      const detail = d.exception && (d.exception.description || d.exception.value) || d.text;
      throw new Error(detail + (d.lineNumber !== undefined ? ` (line ${d.lineNumber})` : ''));
    }
    return r.result.value;
  }
}

// 断言计数：这些套件以前只 print 一句散文汇总，门禁的「零断言即不通过」会把它们
// 全读成假绿灯（2026-12-11 浏览器档首跑实测）。ck() 让每条断言自己报数。
let checks = 0;
function ck(cond, msg) { if (!cond) throw new Error(msg); checks++; return true; }

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  ck(!(!page), '未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: APP_URL });
  // 等 app.js 执行完成（全局词法作用域里出现 state）再开始验证
  for (let i = 0; i < 40; i++) {
    const ready = await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined' && typeof assistantReferenceSource === 'function'`);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  const out = JSON.parse(await cdp.eval(`(function(){
    // 1) 在试卷批改录两道题（10 分 / 12 分），模拟"先建题再找助手"
    state.grading.questions = [
      { id: '16', label: '', type: 'ai', points: 10, standard: '答案甲', rubric: { text: '' } },
      { id: '17', label: '', type: 'ai', points: 12, standard: '', rubric: { text: '' } }
    ];
    // 2) 造两条助手草稿：16 精确命中；17（1）走题号族兜底命中 17；99 清单里没有
    state.assistant.drafts = [
      { id: 'd1', qid: '16', material: '材料一', answer: '答案甲', rubric: '', requirements: '', applied: false },
      { id: 'd2', qid: '17（1）', material: '', answer: '答案乙', rubric: '', requirements: '', applied: false },
      { id: 'd3', qid: '99', material: '', answer: '答案丙', rubric: '', requirements: '', applied: false }
    ];
    const src = assistantReferenceSource(state.assistant.drafts);
    const pointsById = {};
    src.questions.forEach((q) => { pointsById[q.id] = q.points; });

    // 3) 写回校验：细则总分 2 ≠ 题目满分 10，confirm 返回 false 时不得写回
    let confirmShown = null;
    const prevConfirm = window.confirm;
    window.confirm = function(msg){ confirmShown = msg; return false; };
    state.assistant.drafts[0].rubric = '每个得分点 2 分，共 2 分。';
    const applied = applyAssistantDraft('d1');
    window.confirm = prevConfirm;
    const rubricAfter = state.grading.questions[0].rubric;

    return JSON.stringify({
      pointsById,
      confirmShown: confirmShown ? String(confirmShown).slice(0, 120) : null,
      appliedBlocked: applied === false,
      rubricNotWritten: String(rubricAfter && rubricAfter.text || '') === ''
    });
  })()`));

  console.log('浏览器验证结果:', JSON.stringify(out, null, 2));
  ck(!(out.pointsById['16'] !== 10), '16 题 points 应为真实分值 10，实际 ' + out.pointsById['16']);
  ck(!(out.pointsById['17（1）'] !== 12), '17（1）应题号族兜底命中 17 题的 12 分，实际 ' + out.pointsById['17（1）']);
  ck(!(out.pointsById['99'] !== 2), '清单没有的 99 题应回退 2 分');
  ck(!(!out.confirmShown || out.confirmShown.indexOf('不一致') < 0), '总分不一致时应弹 confirm 提示');
  ck(!(!out.appliedBlocked || !out.rubricNotWritten), 'confirm 取消后不得写回细则');
  console.log('\n通过 ' + checks + ' 项，失败 0 项：细则草稿满分以试卷批改题目清单为基准，写回前分值校验可拦截不一致。');
  process.exit(0);
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
