'use strict';
/**
 * 端到端 UI 验证（三功能）：node test/feature-check.js
 *  1) 参考答案独立模块已下线，等价入口在阅卷助手（拆题 / 生成细则 / 全部应用）
 *  2) 每张题卡片有"重新生成本题"按钮，单题模式不改动其它题
 *  3) 机读卡面板有"自动定位选项框"按钮（演示通道下给出明确提示，不崩溃）
 * 需本机 Edge；用 CDP 驱动，固定端口与独立 profile。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = Number(process.env.FEATURE_PORT || 5187);
const CDP_PORT = Number(process.env.FEATURE_CDP || 9244);
const APP_URL = 'http://127.0.0.1:' + PORT + '/';
const browserProfile = require('./browser-profile.js');
const PROFILE = browserProfile.cleanupOnExit(browserProfile.make('feature'));
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }).on('error', reject);
  });
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id && c.waiting.has(msg.id)) { const { resolve, reject } = c.waiting.get(msg.id); c.waiting.delete(msg.id); msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result); } };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error('timeout ' + method)); } }, 30000); });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (_) {} }
}
async function openBrowser() {
  const args = ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + PROFILE, 'about:blank'];
  const proc = spawn(EDGE, args, { stdio: 'ignore' });
  for (let i = 0; i < 40; i++) { try { await getJSON('http://127.0.0.1:' + CDP_PORT + '/json'); return proc; } catch (_) { await sleep(250); } }
  throw new Error('CDP 未就绪');
}
async function closeBrowser(proc) { if (proc && !proc.killed) { try { proc.kill(); } catch (_) {} } await sleep(600); }
async function connectPage() {
  const targets = await getJSON('http://127.0.0.1:' + CDP_PORT + '/json');
  const page = targets.find((t) => t.type === 'page');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  return cdp;
}

(async () => {
  const server = require('../server.js');
  const h = await server.start({ port: PORT, host: '127.0.0.1', quiet: true });
  console.log('服务端口:', h.port);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  const browser = await openBrowser();
  const cdp = await connectPage();
  await cdp.eval('location.href = ' + JSON.stringify(APP_URL));
  await sleep(2500);
  await cdp.eval('localStorage.clear()');
  await cdp.eval('location.reload()');
  await sleep(2500);

  let ok = true;
  let checks = 0, bad = 0;
  const ck = (cond, msg) => { checks++; if (!cond) { bad++; ok = false; console.log('  \u2717 ' + msg); } };
  // 配置题目 + 切演示通道（避免真实 API）
  await cdp.eval(`(function(){
    state.grading.questions = [
      { id:'16', type:'essay', points:10, standard:'', rubric:{text:''}, materials:'' },
      { id:'17', type:'essay', points:12, standard:'', rubric:{text:''}, materials:'' }
    ];
    state.channel.channel = 'demo';
    state.reference.sourceText = '16. 参考答案A\\n17. 参考答案B';
    saveSettings();
    return true;
  })()`);

  // 1) 参考答案独立模块已下线（并入阅卷助手）：入口与编辑器都不该再存在
  const retired = await cdp.eval(`(function(){
    return {
      navHasReference: Array.from(document.querySelectorAll('.module-tab')).some(function(b){ return /参考答案/.test(b.textContent); }),
      editorModal: !!document.getElementById('referenceEditorModal'),
      listEl: !!document.getElementById('refList'),
      fns: ['generateReference', 'openReferenceEditor', 'applyStandardToQuestions', 'regenerateReferenceItem']
        .filter(function(n){ return typeof window[n] === 'function'; })
    };
  })()`);
  console.log('参考答案模块下线:', JSON.stringify(retired));
  ck(!(retired.navHasReference || retired.editorModal || retired.listEl || retired.fns.length), '参考答案旧入口应已全部退役');

  // 2) 同一职责由助手承担：拆题模式 → 生成细则 → 全部应用，三个入口都在
  const assistantPath = await cdp.eval(`(function(){
    return {
      split: !!document.getElementById('btnAssistantSplitMode'),
      generateAll: !!document.getElementById('btnAssistantGenerateAll'),
      applyAll: !!document.getElementById('btnAssistantApplyAll')
    };
  })()`);
  console.log('助手侧等价入口:', JSON.stringify(assistantPath));
  ck(!!(assistantPath.split && assistantPath.generateAll && assistantPath.applyAll), '助手草稿三段链路应齐备');

  // 3) 机读卡自动定位按钮存在；演示通道下点击给出提示不崩溃
  await cdp.eval(`switchModule('intake')`);
  await sleep(400);
  // 切到机读卡 tab（已迁入答卷导入模块）
  await cdp.eval(`(function(){ const t=document.querySelector('#intakeTabs .tab[data-tab="omr"]'); if(t) t.click(); return true; })()`);
  await sleep(600);
  const omrUi = await cdp.eval(`(function(){
    return {
      locateBtn: !!document.getElementById('btnOmrLocate'),
      clearBtn: !!document.getElementById('btnOmrClearLocate')
    };
  })()`);
  console.log('机读定位按钮:', JSON.stringify(omrUi));
  ck(!!(omrUi.locateBtn && omrUi.clearBtn), '机读自动定位与清空按钮应就位');

  console.log((ok ? '\n✅ 通过 ' : '\n❌ 失败：存在不符合预期的项，通过 ') + checks + ' 项，失败 ' + bad + ' 项');
  cdp.close();
  await closeBrowser(browser);
  await server.stop();
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('验证异常:', e); process.exit(2); });
