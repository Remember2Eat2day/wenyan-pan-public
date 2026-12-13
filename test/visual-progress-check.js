'use strict';
/**
 * 执行过程可视化端到端验证：全局转圈 / 助手思考气泡 / 环形进度 / 步骤徽章。
 * 用临时 CDP 驱动，拦截模型接口制造延迟，观察"任务在途"时的可见反馈。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = Number(process.env.VIS_PORT || 5300);
const CDP_PORT = Number(process.env.VIS_CDP || 9500);
const APP_URL = 'http://127.0.0.1:' + PORT + '/';
const browserProfile = require('./browser-profile.js');
const PROFILE = process.env.VIS_PROFILE || browserProfile.cleanupOnExit(browserProfile.make('visual-' + PORT));
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = process.env.SHOT_DIR || path.join(os.tmpdir(), 'wenyan-visual-shots');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function getJSON(url) { return new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (d) => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej)); }

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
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
  send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; }
  async shot(file) { const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); }
}

let ok = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { ok++; console.log('  ✓ ' + name + (detail !== undefined ? ' → ' + JSON.stringify(detail) : '')); }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? ' → ' + JSON.stringify(detail) : '')); }
}

(async () => {
  const server = require('../server.js');
  const h = await server.start({ port: PORT, host: '127.0.0.1', quiet: true });
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  const browser = spawn(EDGE, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + PROFILE, 'about:blank'], { stdio: 'ignore' });
  let ready = false;
  for (let i = 0; i < 60; i++) { try { await getJSON('http://127.0.0.1:' + CDP_PORT + '/json'); ready = true; break; } catch (_) { await sleep(250); } }
  if (!ready) throw new Error('CDP 未就绪');

  const targets = await getJSON('http://127.0.0.1:' + CDP_PORT + '/json');
  const page = targets.find((t) => t.type === 'page');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: APP_URL });
  await sleep(1600);

  // 1) 全局忙碌指示器：拦截 assistant-chat 制造 500ms 延迟，观察在途时 chip 可见、结束后隐藏
  const busy = JSON.parse(await cdp.eval(`(async function(){
    const realFetch = window.fetch.bind(window);
    window.__visRestore = [];
    window.fetch = function(url, opts){
      if (String(url).indexOf('/api/assistant-chat') >= 0) {
        return new Promise(res => setTimeout(() => res(realFetch(url, opts)), 600));
      }
      return realFetch(url, opts);
    };
    document.querySelector('#moduleTabs .module-tab[data-module="assistant"]').click();
    document.querySelector('#assistantInput').value = '16（1）材料：测试。标准答案：A。';
    const p = assistantSend();
    await new Promise(r => setTimeout(r, 200));
    const during = { chip: !document.querySelector('#busyChip').hidden, text: document.querySelector('#busyChipText').textContent,
      thinking: !!document.querySelector('.assistant-thinking'),
      thinkingText: (document.querySelector('.assistant-thinking-text')||{}).textContent || '' };
    await p;
    window.fetch = realFetch;
    const after = { chip: !document.querySelector('#busyChip').hidden, thinking: !!document.querySelector('.assistant-thinking') };
    return JSON.stringify({ during, after });
  })()`));
  check('全局忙碌 chip 与助手思考气泡在请求在途时出现',
    busy.during.chip && busy.during.thinking && busy.during.thinkingText.indexOf('理解') >= 0, busy.during);
  check('回复结束后 chip 与思考气泡都收尾',
    !busy.after.chip && !busy.after.thinking, busy.after);

  // 截一张"请求在途"的实际界面：发起后不等待，趁气泡还在时截图
  await cdp.eval(`(function(){
    const rf = window.fetch.bind(window);
    window.fetch = function(u,o){ if(String(u).indexOf('/api/assistant-chat')>=0) return new Promise(r=>setTimeout(()=>r(rf(u,o)),3500)); return rf(u,o); };
    document.querySelector('#assistantInput').value = '16（1）材料：材料一讲唐代赋税。标准答案：两税法。';
    window.__shotPending = assistantSend().then(()=>{ window.fetch = rf; });
  })()`);
  await sleep(500);
  await cdp.shot(path.join(OUT, 'assistant-thinking.png'));
  await cdp.eval('window.__shotPending');
  await cdp.shot(path.join(OUT, 'assistant-idle.png'));

  // 2) 思考气泡在失败路径也要消失，且保留输入
  const failCase = JSON.parse(await cdp.eval(`(async function(){
    const realFetch = window.fetch.bind(window);
    window.fetch = function(url, opts){
      if (String(url).indexOf('/api/assistant-chat') >= 0) {
        return new Promise((_, rej) => setTimeout(() => rej(new Error('模拟失败')), 600));
      }
      return realFetch(url, opts);
    };
    document.querySelector('#assistantInput').value = '失败测试内容';
    const p = assistantSend();
    await new Promise(r => setTimeout(r, 200));
    const during = !!document.querySelector('.assistant-thinking');
    await p;
    window.fetch = realFetch;
    return JSON.stringify({ during, after: !!document.querySelector('.assistant-thinking'),
      inputKept: document.querySelector('#assistantInput').value, historyLen: state.assistant.history.length });
  })()`));
  check('助手失败时思考气泡清除且输入保留',
    failCase.during && !failCase.after && failCase.inputKept === '失败测试内容', failCase);

  // 3) 步骤徽章：直接调用 setStepBadge 观察，验证第 i/N 计数与收尾
  const step = JSON.parse(await cdp.eval(`(function(){
    document.querySelector('#moduleTabs .module-tab[data-module="assistant"]').click();
    setStepBadge('#qidStepBadge', 2, 5, '正在识别第');
    const badge = document.querySelector('#qidStepBadge');
    const mid = { hidden: badge.hidden, text: badge.textContent, spin: !!badge.querySelector('.busy-spinner') };
    setStepBadge('#qidStepBadge', null);
    return JSON.stringify({ mid, after: badge.hidden });
  })()`));
  check('批量步骤徽章显示第 i/N 且结束隐藏',
    !step.mid.hidden && step.mid.text.indexOf('2 / 5') >= 0 && step.mid.spin && step.after, step);

  // 4) 环形进度：直接调用 setRunProgress 观察 dashoffset、百分比与隐藏
  const ring = JSON.parse(await cdp.eval(`(function(){
    setRunProgress(3, 4, { title:'正在阅卷', detail:'已完成 3 / 4 份答题卡' });
    const wrap = document.querySelector('#runProgress');
    const mid = { hidden: wrap.hidden, pct: document.querySelector('#runProgressPct').textContent,
      offset: Number(document.querySelector('#runProgressRing').getAttribute('stroke-dashoffset')),
      bar: document.querySelector('#runProgressBar').style.width,
      detail: document.querySelector('#runProgressDetail').textContent };
    setRunProgress(0, 0, { hide: true });
    return JSON.stringify({ mid, after: wrap.hidden });
  })()`));
  check('阅卷环形进度按完成数推进并可隐藏',
    !ring.mid.hidden && ring.mid.pct === '75%' && ring.mid.offset > 0 && ring.mid.offset < 30
      && ring.mid.bar === '75%' && ring.after, ring);

  console.log('\n页面错误：见下（无输出即无）');
  await sleep(200);
  try { browser.kill(); } catch (_) {}
  await server.stop();
  console.log('\n' + (fail ? '❌ 失败：存在不符合预期的项' : '✅ 通过：执行过程可视化正常'));
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error(e && e.stack || e); process.exit(1); });
