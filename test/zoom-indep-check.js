'use strict';

/**
 * 三处缩放独立 / Ctrl+滚轮全覆盖 / 提示位置 / OMR 成片度的真实浏览器验证（可选）。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5197
 *   msedge --headless=new --remote-debugging-port=9337 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-indep-profile http://127.0.0.1:5197/
 *   CDP_PORT=9337 APP_URL=http://127.0.0.1:5197/ node test/zoom-indep-check.js
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9337);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5197/';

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
  await cdp.eval(`(function(){ try { localStorage.clear(); } catch(e) {} return true; })()`);
  await cdp.eval('location.reload()');
  await new Promise((r) => setTimeout(r, 2000));

  // 上传一张卡并进入标注页
  await cdp.eval(`(async () => {
    const c = document.createElement('canvas'); c.width = 800; c.height = 1100;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 800, 1100);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    await addFiles([new File([blob], '缩放卡.png', { type: 'image/png' })]);
    document.querySelector('.module-tab[data-module="intake"]').click();
    const pane = document.querySelector('.tab[data-tab="annotate"]');
    if (pane) pane.click();
    renderAnnotate();
    return true;
  })()`);

  // 1) 默认三处 100%
  const defaults = await cdp.eval(`(function(){
    return { anno: stageZoom('anno'), omr: stageZoom('omr'), preview: stageZoom('preview'),
      labels: [document.querySelector('#annoZoomLabel').textContent,
        document.querySelector('#omrZoomLabel').textContent,
        document.querySelector('#zoomLabel').textContent] };
  })()`);
  console.log('默认缩放:', JSON.stringify(defaults));
  ck(!(defaults.anno !== 1 || defaults.omr !== 1 || defaults.preview !== 1), '默认不是 100%');
  ck(!(defaults.labels.some((x) => x !== '100%')), '默认标签不是 100%');
  // 2) 设标注区为 3×，其余必须仍 100%
  const indep = await cdp.eval(`(function(){
    setStageZoom(3, null, 'anno');
    return { anno: stageZoom('anno'), omr: stageZoom('omr'), preview: stageZoom('preview'),
      labels: [document.querySelector('#annoZoomLabel').textContent,
        document.querySelector('#omrZoomLabel').textContent,
        document.querySelector('#zoomLabel').textContent] };
  })()`);
  console.log('标注区 3× 后:', JSON.stringify(indep));
  ck(!(indep.anno !== 3 || indep.omr !== 1 || indep.preview !== 1), '缩放未独立');
  ck(!(indep.labels[0] !== '300%' || indep.labels[1] !== '100%' || indep.labels[2] !== '100%'), '缩放标签串了');
  // 3) 三个视图的 Ctrl+滚轮各改各的
  const wheels = await cdp.eval(`(function(){
    const fire = (sel, scope) => {
      const el = document.querySelector(sel);
      const before = stageZoom(scope);
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
      return { scope, before, after: stageZoom(scope) };
    };
    return [fire('#annoStage', 'anno'), fire('#omrStage', 'omr'), fire('#previewWrap', 'preview')];
  })()`);
  console.log('Ctrl+滚轮:', JSON.stringify(wheels));
  wheels.forEach((w) => { if (!(w.after > w.before)) throw new Error(w.scope + ' 的 Ctrl+滚轮未生效'); });
  ck(!(wheels[1].after !== 1.12), '机读区滚轮被标注区缩放污染');
  // 4) 提示在百分比正下方（zoom-stack）
  const hints = await cdp.eval(`(function(){
    const stacks = document.querySelectorAll('.zoom-stack');
    return Array.prototype.map.call(stacks, (s) => {
      const label = s.querySelector('.zoom-label'), hint = s.querySelector('.zoom-hint');
      const a = label.getBoundingClientRect(), b = hint.getBoundingClientRect();
      return { text: hint.textContent, below: b.top >= a.bottom - 1, sameX: Math.abs(a.left + a.width / 2 - (b.left + b.width / 2)) < 3 };
    });
  })()`);
  console.log('提示位置:', JSON.stringify(hints));
  if (hints.length !== 3 || hints.some((h) => !h.below || !h.sameX || h.text !== 'Ctrl+滚轮')) {
    throw new Error('Ctrl+滚轮 提示未在百分比正下方');
  }

  // 5) OMR 成片度：印刷笔画不冒充填涂
  const omr = await cdp.eval(`(function(){
    const O = window.OmrCore;
    const W = 400, H = 120;
    const grid = { x: 0, y: 0, w: 1, h: 1 };
    const layout = { columns: 1, rowsPerColumn: 1, labelRatio: 0 };
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
    const rects = O.cellRects(1, 4, grid, W, H, layout)[0];
    const c = rects[2];
    x.fillStyle = '#000'; x.fillRect(c.x + c.w * 0.15, c.y + c.h * 0.15, c.w * 0.7, c.h * 0.7);
    rects.forEach((rc, i) => {
      if (i === 2) return;
      x.fillStyle = 'rgb(70,70,70)';
      for (let k = 0; k < 4; k++) x.fillRect(rc.x + rc.w * 0.22, rc.y + rc.h * (0.26 + k * 0.14), rc.w * 0.56, rc.h * 0.05);
    });
    const d = O.detectFromCanvas(cv, 1, 4, grid, { layout }).detections[0];
    return { status: d.status, answer: d.answer, ink: d.scores.map(v => +v.toFixed(2)), solidity: d.solidities.map(v => +v.toFixed(2)) };
  })()`);
  console.log('OMR 成片度:', JSON.stringify(omr));
  ck(!(omr.status !== 'single' || omr.answer !== 'C'), '浏览器端印刷笔画仍被误判');
  console.log('\n通过 ' + checks + ' 项，失败 0 项：三处缩放独立、Ctrl+滚轮全覆盖、提示位置正确、OMR 成片度生效。');
  process.exit(0);
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
