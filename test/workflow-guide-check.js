'use strict';

/**
 * 阅卷流程说明模块专项（1.0.22）。
 *
 * 运行方式：
 *   RUN_TEST=workflow-guide-check.js RUN_PORT=5350 RUN_CDP=9350 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 全局设置第三张通栏卡存在，9 个节点、箭头齐全；
 *   2) 每节点有阶段名/一句话/推荐设置行/data-tip 四段说明；
 *   3) 第 2 步点名「按标注区域识别」，第 4 步承接该模式；
 *   4) 点击 9 个节点跳转到指定模块/页签（走 switchModule + applyPane）；
 *   5) 明暗主题下节点配色跟随 CSS 变量变化。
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

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  if (!page) throw new Error('未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined'`)) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  console.log('\n[流程面板结构]');
  const structure = JSON.parse(await cdp.eval(`(function(){
    var panel = document.querySelector('[data-settings-area="workflow"]');
    var nodes = Array.from(document.querySelectorAll('.wf-node'));
    return JSON.stringify({
      panel: !!panel,
      inSettings: panel ? !!panel.closest('[data-module="settings"]') : false,
      count: nodes.length,
      steps: nodes.map(function(n){ return Number(n.dataset.step); }),
      arrows: document.querySelectorAll('.wf-arrow').length,
      turns: document.querySelectorAll('.wf-turn').length
    });
  })()`));
  check('全局设置里有第三张通栏流程卡', structure.panel && structure.inSettings, structure);
  check('恰好 9 个节点且编号 1—9', structure.count === 9 && structure.steps.join(',') === '1,2,3,4,5,6,7,8,9', structure);
  check('横向箭头 6 个 + 折返箭头 2 个', structure.arrows === 6 && structure.turns === 2, structure);

  console.log('\n[节点内容：做什么/推荐设置/下一步]');
  const content = JSON.parse(await cdp.eval(`(function(){
    var nodes = Array.from(document.querySelectorAll('.wf-node'));
    return JSON.stringify(nodes.map(function(n){
      var tip = n.querySelector('.info-tip');
      var rec = n.querySelector('.wf-rec');
      var txt = tip ? (tip.dataset.tip || '') : '';
      return {
        step: Number(n.dataset.step),
        title: (n.querySelector('.wf-title') || {}).textContent || '',
        desc: (n.querySelector('.wf-desc') || {}).textContent || '',
        rec: rec ? rec.textContent : '',
        tipLen: txt.length,
        hasDo: txt.indexOf('做什么：') >= 0,
        hasRec: txt.indexOf('推荐设置：') >= 0,
        hasNext: txt.indexOf('下一步：') >= 0
      };
    }));
  })()`));
  check('每节点都有阶段名与一句话', content.every((x) => x.title.trim() && x.desc.trim()), content);
  check('每节点都有「推荐设置」行（页面直接可见）', content.every((x) => x.rec.indexOf('推荐设置') >= 0), content);
  check('每节点 data-tip 含做什么/推荐设置/下一步三段', content.every((x) => x.hasDo && x.hasRec && x.hasNext), content);

  console.log('\n[关键衔接：第 2 步模式 → 第 4 步标注]');
  const step2 = content.find((x) => x.step === 2);
  const step4 = content.find((x) => x.step === 4);
  check('第 2 步点名「按标注区域识别」', step2.rec.indexOf('按标注区域识别') >= 0, step2);
  const step4Tip = JSON.parse(await cdp.eval(`(function(){
    var n = document.querySelector('.wf-node[data-step="4"]');
    return JSON.stringify({ tip: n.querySelector('.info-tip').dataset.tip });
  })()`));
  check('第 4 步提示承接第 2 步的模式', step4Tip.tip.indexOf('第 2 步') >= 0 && step4Tip.tip.indexOf('按标注区域识别') >= 0, step4Tip);

  console.log('\n[点击 9 个节点跳转]');
  const targets = [
    // 全局设置没有页签（两张卡直接排列），第 1 步只需跳到 settings 模块
    { step: 1, module: 'settings', pane: '' },
    { step: 2, module: 'intake', pane: 'gallery' },
    { step: 3, module: 'intake', pane: 'gallery' },
    { step: 4, module: 'intake', pane: 'annotate' },
    { step: 5, module: 'intake', pane: 'omr' },
    { step: 6, module: 'assistant', pane: '' },
    { step: 7, module: 'grading', pane: 'cards' },
    { step: 8, module: 'grading', pane: 'cards' },
    { step: 9, module: 'grading', pane: 'scores' }
  ];
  for (const target of targets) {
    const nav = JSON.parse(await cdp.eval(`(function(){
      var node = document.querySelector('.wf-node[data-step="${target.step}"]');
      node.click();
      var activeMod = document.querySelector('.module.active');
      var activeTab = activeMod ? activeMod.querySelector('.tabs .tab.active') : null;
      return JSON.stringify({
        module: activeMod ? activeMod.dataset.module : '',
        pane: activeTab ? activeTab.dataset.tab : ''
      });
    })()`));
    const ok = nav.module === target.module && (!target.pane || nav.pane === target.pane);
    check(`第 ${target.step} 步跳到 ${target.module}/${target.pane || '当前页签'}`, ok, nav);
  }

  console.log('\n[主题变量跟随]');
  const theme = JSON.parse(await cdp.eval(`(function(){
    function colors(){
      var n = document.querySelector('.wf-node');
      var num = n.querySelector('.wf-num');
      return {
        nodeBg: getComputedStyle(n).backgroundColor,
        numColor: getComputedStyle(num).color,
        cssPrimary: getComputedStyle(document.body).getPropertyValue('--primary').trim(),
        bodyClass: document.body.className
      };
    }
    switchModule('settings');
    var light = colors();
    setTheme('dark');
    var dark = colors();
    setTheme('light');
    return JSON.stringify({ light: light, dark: dark });
  })()`));
  check('切换主题后节点配色随变量变化', theme.light.nodeBg !== theme.dark.nodeBg || theme.light.numColor !== theme.dark.numColor, theme);

  console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
