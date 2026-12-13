'use strict';

/**
 * OMR 印刷字母误判修复的真实浏览器验证（可选）。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5194
 *   msedge --headless=new --remote-debugging-port=9334 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-omr-profile http://127.0.0.1:5194/
 *   CDP_PORT=9334 APP_URL=http://127.0.0.1:5194/ node test/omr-browser-check.js
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9334);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5194/';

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

// 断言计数：这些套件以前只 print 一句散文汇总，门禁的「零断言即不通过」会把它们
// 全读成假绿灯（2026-12-11 浏览器档首跑实测）。ck() 让每条断言自己报数。
let checks = 0;
function ck(cond, msg) { if (!cond) throw new Error(msg); checks++; return true; }

(async () => {
  const targets = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = targets.find((t) => t.type === 'page' && (t.url === APP_URL || t.url.startsWith('about:blank')))
    || targets.find((t) => t.type === 'page');
  ck(!(!page), '未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await new Promise((r) => setTimeout(r, 2000));

  const out = await cdp.eval(`(function () {
    const O = window.OmrCore;
    if (!O) return { error: 'OmrCore 未加载' };
    const W = 400, H = 120;
    const grid = { x: 0, y: 0, w: 1, h: 1 };
    const layout = { columns: 1, rowsPerColumn: 1, labelRatio: 0, topSkip: 0, bottomSkip: 0 };
    function make(bg) {
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const x = c.getContext('2d'); x.fillStyle = 'rgb(' + bg + ',' + bg + ',' + bg + ')'; x.fillRect(0, 0, W, H);
      return { c: c, x: x, paint: function (r, v, fx, fy, fw, fh) {
        x.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
        x.fillRect(r.x + r.w * fx, r.y + r.h * fy, r.w * fw, r.h * fh);
      } };
    }
    const rects = O.cellRects(1, 4, grid, W, H, layout)[0];
    const letter = function (s) { s.paint(rects[0], 60, 0.4, 0.3, 0.2, 0.4); s.paint(rects[1], 60, 0.4, 0.3, 0.2, 0.4); s.paint(rects[2], 60, 0.4, 0.3, 0.2, 0.4); s.paint(rects[3], 60, 0.4, 0.3, 0.2, 0.4); };
    const single = make(255); letter(single); single.paint(rects[2], 20, 0.15, 0.15, 0.7, 0.7);
    const onlyLetters = make(255); letter(onlyLetters);
    const gray = make(130); gray.paint(rects[1], 50, 0.15, 0.15, 0.7, 0.7); gray.paint(rects[0], 100, 0.45, 0.45, 0.12, 0.12);
    const d1 = O.detectFromCanvas(single.c, 1, 4, grid, { layout }).detections[0];
    const d2 = O.detectFromCanvas(onlyLetters.c, 1, 4, grid, { layout }).detections[0];
    const d3 = O.detectFromCanvas(gray.c, 1, 4, grid, { layout }).detections[0];
    const d4 = O.detectFromCanvas(gray.c, 1, 4, grid, { layout, adaptive: false, threshold: 150 }).detections[0];
    const res = O.buildOmrResult({
      keyAnswers: ['C'], points: [2],
      detections: [{ answer: '', status: 'uncertain', reason: '识别不确定（填涂过弱，请留意核对）' }]
    });
    return {
      printedPlusMark: { status: d1.status, answer: d1.answer, scores: d1.scores.map(function (v) { return +v.toFixed(3); }) },
      onlyPrinted: { status: d2.status, answer: d2.answer, scores: d2.scores.map(function (v) { return +v.toFixed(3); }) },
      grayAdaptive: { status: d3.status, answer: d3.answer, scores: d3.scores.map(function (v) { return +v.toFixed(3); }) },
      grayFixed: { status: d4.status },
      uncertainReview: { status: res.results[0].status, answer: res.results[0].studentAnswer, score: res.results[0].score, notes: res.results[0].infoNotes }
    };
  })()`);

  console.log('浏览器 OMR 验证:', JSON.stringify(out, null, 2));
  ck(!(out.error), out.error);
  ck(!(out.printedPlusMark.status !== 'single' || out.printedPlusMark.answer !== 'C'), '印刷字母 + 填涂 未判单选');
  ck(!(out.onlyPrinted.status !== 'blank'), '纯印刷字母未判空白');
  ck(!(out.grayAdaptive.status !== 'single' || out.grayAdaptive.answer !== 'B'), '灰底自适应识别失败');
  ck(!(out.grayFixed.status !== 'multiple'), '固定阈值反例未复现');
  ck(!(out.uncertainReview.status !== 'wrong' || out.uncertainReview.answer !== '' || out.uncertainReview.score !== 0), '不确定题未按 0 分计');
  ck(!(!out.uncertainReview.notes.some((x) => /识别不确定/.test(x))), '不确定题提示未写明识别不确定');
  console.log('\n通过 ' + checks + ' 项，失败 0 项：浏览器端印刷字母不再误判为多选，灰底自适应生效，不确定题按 0 分计并附提示。');
  process.exit(0);
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
