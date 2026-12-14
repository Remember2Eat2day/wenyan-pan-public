'use strict';
/**
 * 机读卡左侧折叠布局专项（1.1.3）。
 * 运行：RUN_TEST=omr-layout-check.js RUN_PORT=5444 RUN_CDP=9444 node test/.tmp-runner.js
 * 覆盖：默认展开基本设置+标准答案、另两块收起、textarea 3 行、一屏可见、
 *       折叠状态存 localStorage 且跨 renderOmr 恢复。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9444);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5444/';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    require('http').get(url, (res) => {
      let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve(JSON.parse(t)));
    }).on('error', reject);
  });
}
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.pending.has(msg.id)) {
        const { resolve, reject } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    };
    return c;
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}
let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + '\n      ' + JSON.stringify(detail)); }
}

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  const c = await Cdp.connect(page.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  const fresh=new URL(APP_URL);
  fresh.searchParams.set('layoutTest',String(Date.now()));
  await c.send('Page.navigate', { url: fresh.href });
  for (let i = 0; i < 40; i++) {
    if (await c.eval(`location.href===${JSON.stringify(fresh.href)} && document.readyState==='complete' && typeof state!=='undefined'`)) break;
    await new Promise(r => setTimeout(r, 250));
  }
  await new Promise(r => setTimeout(r, 400));

  console.log('\n[默认折叠状态]');
  const def = JSON.parse(await c.eval(`(function(){
    localStorage.removeItem('answer-sheet-grader.omr-folds');
    switchModule('intake'); applyPane('intake', 'omr');
    var m = {};
    document.querySelectorAll('.omr-group[data-omr-fold]').forEach(function(d){ m[d.dataset.omrFold] = d.open; });
    var ta = document.getElementById('omrAnswerKey');
    return JSON.stringify({ folds: m, rows: ta.rows, sideScroll: document.querySelector('.omr-side').scrollHeight,
      sideClient: document.querySelector('.omr-side').clientHeight });
  })()`));
  check('基本设置与标准答案默认展开', def.folds.basic && def.folds.answers, def);
  check('自动对齐与每题分值默认收起', !def.folds.align && !def.folds.scores, def);
  check('答案框压到 3 行', def.rows === 3, def);

  console.log('\n[一屏可见]');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const fit = JSON.parse(await c.eval(`(function(){
    var side = document.querySelector('.omr-side');
    var answers = document.querySelector('.omr-group[data-omr-fold="answers"]');
    var r = answers.getBoundingClientRect();
    return JSON.stringify({ sideScroll: side.scrollHeight, sideClient: side.clientHeight,
      answersBottom: Math.round(r.bottom), vh: window.innerHeight });
  })()`));
  check('默认折叠下左侧无需滚动', fit.sideScroll <= fit.sideClient + 2, fit);
  check('标准答案在视口内可见', fit.answersBottom < fit.vh, fit);
  await c.send('Emulation.clearDeviceMetricsOverride');

  console.log('\n[折叠状态记忆]');
  await c.eval(`(function(){
    document.querySelector('.omr-group[data-omr-fold="align"]').open = true;
    document.querySelector('.omr-group[data-omr-fold="answers"]').open = false;
    return true;
  })()`);
  for (let i=0;i<40;i++) {
    if(await c.eval(`JSON.parse(localStorage.getItem('answer-sheet-grader.omr-folds')||'{}').align===true`))break;
    await new Promise(r=>setTimeout(r,100));
  }
  const mem = JSON.parse(await c.eval(`(function(){
    var stored = JSON.parse(localStorage.getItem('answer-sheet-grader.omr-folds') || '{}');
    return JSON.stringify({ storedAlign: stored.align, storedAnswers: stored.answers });
  })()`));
  check('折叠切换写入 localStorage', mem.storedAlign === true && mem.storedAnswers === false, mem);
  const restored = JSON.parse(await c.eval(`(function(){
    // 模拟重进页签：先改回默认，再 renderOmr 恢复
    document.querySelector('.omr-group[data-omr-fold="align"]').open = false;
    document.querySelector('.omr-group[data-omr-fold="answers"]').open = true;
    renderOmr();
    return JSON.stringify({
      align: document.querySelector('.omr-group[data-omr-fold="align"]').open,
      answers: document.querySelector('.omr-group[data-omr-fold="answers"]').open
    });
  })()`));
  check('重进页签恢复上次折叠状态', restored.align === true && restored.answers === false, restored);

  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
