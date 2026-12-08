'use strict';

/**
 * 侧栏一屏化专项（1.0.24）。
 *
 * 运行方式：
 *   RUN_TEST=sidebar-no-scroll-check.js RUN_PORT=5350 RUN_CDP=9350 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 1440x900 / 1366x768 / 1280x720 下答卷导入左侧栏无纵向滚条；
 *   2) 归档、拖拽、PDF 归组、四个参数、快捷按钮全部完整可见不被裁切；
 *   3) 助手长期记忆整块自然展开、内部无滚条，控件完整可见；
 *   4) 待应用结果仍可滚动，草稿多时不会把长期记忆挤变形。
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

const MEASURE_INTAKE = `(function(){
  var side = document.getElementById('intakeSidebar');
  var sr = side.getBoundingClientRect();
  var ids = ['examNameInput','btnChooseArchiveRoot','btnOpenArchiveFolder','dropzone',
    'pdfPageModeBox','pdfPagesPerSheet','cfgColumnMode','cfgMaxDim','cfgColumnMaxDim',
    'cfgQuality','cfgColumnSensitivity','btnMaxDimHigh','btnRedetect','btnClearFiles','fileCounter'];
  var clipped = ids.filter(function(id){
    var el = document.getElementById(id);
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.top < sr.top - 1 || r.bottom > sr.bottom + 1 || r.width === 0 || r.height === 0;
  });
  return JSON.stringify({
    client: side.clientHeight, scroll: side.scrollHeight,
    overflowY: getComputedStyle(side).overflowY,
    clipped: clipped,
    quickRow: !!document.querySelector('.intake-quick-actions')
  });
})()`;

const MEASURE_MEMORY = `(function(){
  var panel = document.querySelector('.assistant-memory-panel');
  var body = panel.querySelector('.panel-body');
  var pr = panel.getBoundingClientRect();
  var ids = ['assistantMemoryCategory','assistantMemoryInput','btnAssistantAddMemory','btnAssistantMemoryManage'];
  var clipped = ids.filter(function(id){
    var el = document.getElementById(id);
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.top < pr.top - 1 || r.bottom > pr.bottom + 1 || r.width === 0 || r.height === 0;
  });
  return JSON.stringify({
    bodyClient: body.clientHeight, bodyScroll: body.scrollHeight,
    bodyOverflow: getComputedStyle(body).overflowY,
    flex: getComputedStyle(panel).flexGrow,
    clipped: clipped,
    panelBottom: Math.round(pr.bottom), viewH: window.innerHeight
  });
})()`;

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

  for (const size of [[1440, 900], [1366, 768], [1280, 720]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false
    });
    await cdp.eval(`switchModule('intake'); true`);
    const intake = JSON.parse(await cdp.eval(MEASURE_INTAKE));
    console.log('\n[答卷导入侧栏 ' + size.join('x') + '] ' + JSON.stringify(intake));
    check(size.join('x') + ' 侧栏无纵向滚条', intake.overflowY === 'hidden' && intake.scroll <= intake.client + 1, intake);
    check(size.join('x') + ' 关键控件完整可见', intake.clipped.length === 0, intake.clipped);
    check(size.join('x') + ' 快捷按钮已并为一行', intake.quickRow, intake);
  }

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 900, deviceScaleFactor: 1, mobile: false
  });
  await cdp.eval(`switchModule('assistant'); true`);
  const memory = JSON.parse(await cdp.eval(MEASURE_MEMORY));
  console.log('\n[助手长期记忆] ' + JSON.stringify(memory));
  check('长期记忆面板内部无滚条且内容完整', memory.bodyScroll <= memory.bodyClient + 1
    && memory.bodyOverflow === 'visible', memory);
  check('长期记忆不再按 3 成高度硬挤', Number(memory.flex) === 0, memory);
  check('长期记忆控件完整可见', memory.clipped.length === 0 && memory.panelBottom <= memory.viewH, memory);

  const drafts = JSON.parse(await cdp.eval(`(function(){
    state.assistant.drafts = Array.from({length: 12}, function(_, i){
      return { id: 'd' + i, qid: '第' + i + '题', material: '材料', answer: '答案', rubric: '', applied: false, createdAt: Date.now() };
    });
    renderAssistantDrafts();
    var body = document.querySelector('.assistant-drafts-panel .panel-body');
    return JSON.stringify({ scroll: body.scrollHeight, client: body.clientHeight, overflow: getComputedStyle(body).overflowY });
  })()`));
  console.log('\n[待应用结果] ' + JSON.stringify(drafts));
  check('草稿多时待应用结果仍可滚动', drafts.scroll > drafts.client && drafts.overflow === 'auto', drafts);

  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
