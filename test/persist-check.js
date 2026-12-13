'use strict';
/**
 * 数据持久化端到端验证：模拟"填写答案/评分细则 → 退出 → 重新打开"，
 * 确认在固定端口下 localStorage 数据能被读回（修复桌面版随机端口导致数据流失的问题）。
 *
 * 用法：node test/persist-check.js
 * 需本机有 Edge/Chrome；用 CDP 驱动，同一次验证内固定 user-data-dir 与固定端口。
 * 每次运行默认使用独立临时 profile，避免残留 Edge 进程污染"退出重开"的判定。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = Number(process.env.PERSIST_PORT || 5198);
// 按进程分配调试端口，避免上一次残留的 Edge 调试实例被误连到本次验证。
const CDP_PORT = Number(process.env.PERSIST_CDP || (10000 + (process.pid % 2000)));
const APP_URL = 'http://127.0.0.1:' + PORT + '/';
const browserProfile = require('./browser-profile.js');
const PROFILE = process.env.PERSIST_PROFILE || browserProfile.cleanupOnExit(browserProfile.make('persist-' + PORT));
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); }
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
      }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error('timeout ' + method)); } }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

async function openBrowser() {
  const args = [
    '--headless=new',
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + PROFILE,
    'about:blank'
  ];
  const proc = spawn(EDGE, args, { stdio: 'ignore', detached: false });
  // 等 CDP 就绪
  for (let i = 0; i < 40; i++) {
    try { await getJSON('http://127.0.0.1:' + CDP_PORT + '/json'); return proc; } catch (_) { await sleep(250); }
  }
  throw new Error('CDP 未就绪');
}
async function cdpAlive() {
  try { await getJSON('http://127.0.0.1:' + CDP_PORT + '/json'); return true; } catch (_) { return false; }
}
async function closeBrowser(proc) {
  if(proc)for(let i=0;i<50 && proc.exitCode===null;i++) await sleep(100);
  // 直接 kill 浏览器进程可能来不及把 localStorage 刷到磁盘；等 CDP 真正退出，
  // 仍有残留进程时再按进程树结束，避免下一轮连到旧实例读到旧数据。
  for (let i = 0; i < 40; i++) {
    if (!(await cdpAlive())) break;
    await sleep(150);
  }
  if (await cdpAlive() && proc && proc.pid) {
    try {
      require('child_process').execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch (_) {}
  }
  await sleep(300);
}
async function connectPage() {
  const targets = await getJSON('http://127.0.0.1:' + CDP_PORT + '/json');
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  return cdp;
}

(async () => {
  const server = require('../server.js');
  const h = await server.start({ port: PORT, host: '127.0.0.1', quiet: true });
  console.log('服务端口:', h.port);

  // 清理旧 profile 保证干净起点
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}

  const MARKER_CLASS = '持久化测试班级';
  const MARKER_NAME = '持久化测试学生';
  const MARKER_RUBRIC = '评分细则持久化标记_' + Date.now();

  let browser = await openBrowser();
  let cdp = await connectPage();
  await cdp.eval('location.href = ' + JSON.stringify(APP_URL));
  await sleep(2500);

  // 模拟用户填写数据：直接改内存 state 并调用前端保存函数（与真实交互同一路径）
  const wrote = await cdp.eval(`(function(){
    state.grading.questions = [{ id:'16', type:'essay', standard:'标准答案A', score:10, materials:'第16题材料', rubric:{ text: ${JSON.stringify(MARKER_RUBRIC)} } }];
    state.grading.materials = { '16': '材料文本X' };
    state.channel.model = 'persist-model-x';
    if (typeof window.saveSettings === 'function') window.saveSettings();
    return JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}').grading.questions[0].rubric.text;
  })()`);
  console.log('写入 localStorage 的评分细则:', wrote);
  /* 写完立刻关浏览器会让 localStorage 来不及 flush（LevelDB 是异步落盘），重启后读到的
     就是默认设置——同一段代码两次跑出 1 败 1 过，根因在这里。先 reload 并轮询确认
     「刷新后标记还在」，才算真的写进去了。 */
  await cdp.eval('location.reload(); true');
  let flushed = '';
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    flushed = await cdp.eval(`(function(){ try { return (JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1')||'{}').grading.questions[0].rubric.text) || ''; } catch (e) { return ''; } })()`);
    if (flushed === MARKER_RUBRIC && await cdp.eval("document.readyState==='complete' && typeof state!=='undefined'")) break;
  }
  console.log('刷新后仍在 localStorage 的评分细则:', flushed);
  try { await cdp.send('Browser.close'); } catch (_) {}
  cdp.close();
  await closeBrowser(browser);

  // 重新打开同一 profile + 同一端口（模拟退出后重开桌面程序）
  browser = await openBrowser();
  cdp = await connectPage();
  await cdp.eval('location.href = ' + JSON.stringify(APP_URL));
  // init 是异步的：页面慢时上一秒还空着、下一秒才恢复，固定 sleep 会读回默认值。
  // 下面的读回改为轮询（最多 20 秒），到点仍不对才算真失败。
  await sleep(1200);

  const READBACK = `(function(){
    const raw = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}');
    if (typeof state === 'undefined') return {};
    return {
      lsRubric: raw.grading && raw.grading.questions && raw.grading.questions[0] && raw.grading.questions[0].rubric && raw.grading.questions[0].rubric.text,
      stateRubric: state.grading.questions[0] && state.grading.questions[0].rubric && state.grading.questions[0].rubric.text,
      stateModel: state.channel.model,
      stateMaterial: state.grading.materials && state.grading.materials['16']
    };
  })()`;
  let restored = {};
  for (let i = 0; i < 40; i++) {
    restored = await cdp.eval(READBACK);
    if (restored.lsRubric === MARKER_RUBRIC && restored.stateRubric === MARKER_RUBRIC
      && restored.stateModel === 'persist-model-x') break;
    await sleep(500);
  }
  console.log('重启后读回:', JSON.stringify(restored, null, 2));

  const parts = [
    ['localStorage 里的细则', restored.lsRubric === MARKER_RUBRIC],
    ['state 里的细则', restored.stateRubric === MARKER_RUBRIC],
    ['state 里的模型名', restored.stateModel === 'persist-model-x']
  ];
  const ok = parts.every((x) => x[1]);
  const bad = parts.filter((x) => !x[1]).length;
  parts.forEach((x) => console.log('  ' + (x[1] ? '\u2713 ' + x[0] : '\u2717 ' + x[0] + ' 未恢复')));
  console.log((ok ? '\n✅ 通过 ' : '\n❌ 失败：数据未正确恢复，通过 ') + parts.length + ' 项，失败 ' + bad + ' 项');

  try { await cdp.send('Browser.close'); } catch (_) {}
  cdp.close();
  await closeBrowser(browser);
  await server.stop();
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('验证异常:', e); process.exit(2); });
