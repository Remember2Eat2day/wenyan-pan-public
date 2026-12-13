'use strict';

/**
 * 模块页签状态独立 + 内置默认长期记忆的真实浏览器验证（可选）。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5228
 *   msedge --headless=new --remote-debugging-port=9366 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-pane-profile http://127.0.0.1:5228/
 *   CDP_PORT=9366 APP_URL=http://127.0.0.1:5228/ node test/pane-memory-check.js
 *
 * 覆盖：
 *   A. 页签独立性：grading 停在评分结果 → 切 intake 停在浏览 → 切回 grading 仍是评分结果；
 *      intake 停在标注 → 切走再切回仍是标注；刷新后两模块页签都保持。
 *   B. 内置默认记忆：新装（清空 localStorage）自带两条题号规则、默认启用、
 *      注入提示词；重启不重复注入；停用后重启保持停用；删除后重启不复活。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9366);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5228/';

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
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(String(d.exception && (d.exception.description || d.exception.value) || d.text));
    }
    return r.result.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0; let fail = 0;
function chk(cond, msg, detail) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (detail ? '  ' + detail : '')); }
}

// 某模块当前 active 页签（DOM 事实）+ state 记录 + localStorage 持久化
const paneSnap = (cdp, mod) => cdp.eval(`(function(){
  const m = document.querySelector('.module[data-module="${mod}"]');
  const activePane = m && m.querySelector('.tab-pane.active');
  const activeTab = m && m.querySelector('.tabs .tab.active');
  let stored = null;
  try { stored = JSON.parse(localStorage.getItem('answer-sheet-grader.panes') || '{}'); } catch (e) {}
  return {
    pane: activePane ? activePane.dataset.pane : null,
    tab: activeTab ? activeTab.dataset.tab : null,
    statePane: state.ui.panes["${mod}"],
    storedPane: stored ? stored["${mod}"] : null,
    moduleActive: !!(m && m.classList.contains('active'))
  };
})()`);

const clickTab = (cdp, mod, tab) => cdp.eval(`(function(){
  const t = document.querySelector('.module[data-module="${mod}"] .tabs .tab[data-tab="${tab}"]');
  if (!t) throw new Error('未找到页签 ${mod}/${tab}');
  t.click();
  return true;
})()`);

const switchTo = (cdp, mod) => cdp.eval(`(function(){
  document.querySelector('#moduleTabs .module-tab[data-module="${mod}"]').click();
  return true;
})()`);

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL.replace(/\/$/, '')) >= 0) || list.find((x) => x.type === 'page');
  if (!page) throw new Error('未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  // ---- 全新安装态：清空 localStorage 后重载 ----
  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await sleep(1500);
  await cdp.eval(`(function(){ try { localStorage.clear(); } catch(e){} return true; })()`);
  await cdp.eval('location.reload()');
  await sleep(2500);

  console.log('A. 页签状态独立');

  // grading 切到评分结果
  await switchTo(cdp, 'grading');
  await clickTab(cdp, 'grading', 'scores');
  let g = await paneSnap(cdp, 'grading');
  chk(g.pane === 'scores' && g.statePane === 'scores' && g.storedPane === 'scores',
    'grading 停在评分结果（DOM/state/localStorage 一致）', JSON.stringify(g));

  // 切到 intake（默认浏览），grading 的记录不被覆盖
  await switchTo(cdp, 'intake');
  let i = await paneSnap(cdp, 'intake');
  chk(i.pane === 'gallery' && i.moduleActive, 'intake 默认显示答题卡浏览', JSON.stringify(i));
  g = await paneSnap(cdp, 'grading');
  chk(g.storedPane === 'scores' && g.statePane === 'scores', '切走后 grading 页签记录保留', JSON.stringify(g));

  // intake 切到标注
  await clickTab(cdp, 'intake', 'annotate');
  i = await paneSnap(cdp, 'intake');
  chk(i.pane === 'annotate' && i.storedPane === 'annotate', 'intake 停在答题区标注', JSON.stringify(i));

  // 切回 grading：应恢复评分结果页签（问题2的正向回路）
  await switchTo(cdp, 'grading');
  g = await paneSnap(cdp, 'grading');
  chk(g.pane === 'scores' && g.tab === 'scores' && g.moduleActive,
    '切回 grading 恢复评分结果页签（不再被拉回评阅情况）', JSON.stringify(g));

  // 切回 intake：应恢复标注页签（问题2的反向回路）
  await switchTo(cdp, 'intake');
  i = await paneSnap(cdp, 'intake');
  chk(i.pane === 'annotate' && i.tab === 'annotate',
    '切回 intake 恢复答题区标注页签（不再空白/回跳浏览）', JSON.stringify(i));

  // 刷新后两模块页签都保持
  await cdp.eval('location.reload()');
  await sleep(2500);
  i = await paneSnap(cdp, 'intake');
  g = await paneSnap(cdp, 'grading');
  chk(i.storedPane === 'annotate' && g.storedPane === 'scores', '刷新后页签持久化仍在', JSON.stringify({ i, g }));
  // 当前模块（intake）刷新后直接显示标注页签
  chk(i.pane === 'annotate', '刷新后 intake 当前页签即标注', JSON.stringify(i));
  // 切到 grading 后应显示评分结果
  await switchTo(cdp, 'grading');
  g = await paneSnap(cdp, 'grading');
  chk(g.pane === 'scores', '刷新后 grading 恢复评分结果页签', JSON.stringify(g));

  console.log('\nB. 内置默认长期记忆（当前已是清空 localStorage 的新装态）');
  const memSnap = () => cdp.eval(`(function(){
    const items = state.assistant.memory.items || [];
    const b1 = items.find((x) => x.id === 'builtin-qid-split');
    const b2 = items.find((x) => x.id === 'builtin-qid-display-only');
    const prompt = window.MemoryStore.serializeForPrompt(state.assistant.memory);
    return {
      total: items.length,
      b1: b1 ? { category: b1.category, source: b1.source, enabled: b1.enabled !== false } : null,
      b2: b2 ? { category: b2.category, source: b2.source, enabled: b2.enabled !== false } : null,
      inPrompt1: prompt.indexOf('必须拆分为独立的小题题号') >= 0,
      inPrompt2: prompt.indexOf('严格以试卷批改区实际显示的题号为准') >= 0
    };
  })()`);

  let m = await memSnap();
  chk(m.b1 && m.b1.enabled && m.b1.source === 'builtin' && m.b1.category === 'qid',
    '规则1（大题小问拆分）默认自带且启用', JSON.stringify(m.b1));
  chk(m.b2 && m.b2.enabled && m.b2.source === 'builtin' && m.b2.category === 'qid',
    '规则2（以批改区题号为准）默认自带且启用', JSON.stringify(m.b2));
  chk(m.inPrompt1 && m.inPrompt2, '两条规则均已注入助手提示词', JSON.stringify({ p1: m.inPrompt1, p2: m.inPrompt2 }));

  // 重启不重复注入
  await cdp.eval('location.reload()');
  await sleep(2500);
  const m2 = await memSnap();
  chk(m2.total === m.total && m2.b1 && m2.b2, '重启后不重复注入（条数不变）', `${m.total} -> ${m2.total}`);

  // 用户停用规则1 → 重启保持停用（尊重用户管理）
  await cdp.eval(`(function(){
    const it = state.assistant.memory.items.find((x) => x.id === 'builtin-qid-split');
    it.enabled = false;
    window.MemoryStore.syncLegacy(state.assistant.memory);
    saveSettings();
    return true;
  })()`);
  await cdp.eval('location.reload()');
  await sleep(2500);
  const m3 = await memSnap();
  chk(m3.b1 && m3.b1.enabled === false, '用户停用后重启保持停用', JSON.stringify(m3.b1));
  chk(!m3.inPrompt1 && m3.inPrompt2, '停用条目退出提示词，另一条不受影响', JSON.stringify({ p1: m3.inPrompt1, p2: m3.inPrompt2 }));

  // 用户删除规则2 → 记 dismissed → 重启不复活
  await cdp.eval(`(function(){
    state.assistant.memory.items = state.assistant.memory.items.filter((x) => x.id !== 'builtin-qid-display-only');
    const dismissed = loadBuiltinMemDismissed();
    if (dismissed.indexOf('builtin-qid-display-only') < 0) dismissed.push('builtin-qid-display-only');
    saveBuiltinMemDismissed(dismissed);
    window.MemoryStore.syncLegacy(state.assistant.memory);
    saveSettings();
    return true;
  })()`);
  await cdp.eval('location.reload()');
  await sleep(2500);
  const m4 = await memSnap();
  chk(!m4.b2 && !m4.inPrompt2, '用户删除后重启不复活', JSON.stringify(m4.b2));
  chk(m4.b1 && m4.b1.enabled === false, '另一条内置记忆（停用态）原样保留', JSON.stringify(m4.b1));

  cdp.ws.close();
  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
