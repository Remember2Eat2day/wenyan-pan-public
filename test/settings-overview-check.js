'use strict';
/**
 * 全局设置总览端到端验证（1.3.2）：浏览器里真实点击，验证
 * 一级页签切换与停留记忆、二级折叠开合记忆、当前值摘要实时跟随、
 * 演示通道整组隐藏、连接状态点三态、流程卡跳转、每页一屏放得下。
 *
 *   node server.js --port 5208
 *   msedge --headless=new --remote-debugging-port=9346 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-132 http://127.0.0.1:5208/
 *   CDP_PORT=9346 APP_URL=http://127.0.0.1:5208/ node test/settings-overview-check.js
 */
const http = require('http');
const CDP_PORT = Number(process.env.CDP_PORT || 9346);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5208/';
const LS_SETTINGS = 'answer-sheet-grader.settings.v1';
const LS_FOLDS = 'answer-sheet-grader.settings-folds.v1';
const PANES_KEY = 'answer-sheet-grader.panes';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJSON = (u) => new Promise((res, rej) => {
  http.get(u, (r) => { let t = ''; r.on('data', (c) => t += c); r.on('end', () => res(JSON.parse(t))) }).on('error', rej);
});
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => { const x = JSON.parse(m.data); if (x.id && c.pending.has(x.id)) { c.pending.get(x.id)(x); c.pending.delete(x.id); } };
    return c;
  }
  send(method, params) {
    return new Promise((res, rej) => {
      const id = ++this.id;
      this.pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.exceptionDetails) throw new Error(String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  }
}

(async () => {
  const targets = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = targets.find((t) => t.type === 'page' && t.url.indexOf(APP_URL) >= 0) || targets.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  // 每次导航都注入错误收集器，最后统一读，避免把"没断言"当成通过
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'window.__errs=[];window.addEventListener("error",function(e){window.__errs.push(String(e.message))});'
      + 'window.addEventListener("unhandledrejection",function(e){window.__errs.push("promise: "+String(e.reason))});'
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1512, height: 944, deviceScaleFactor: 1, mobile: false });
  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await sleep(1800);
  await cdp.eval('(function(){ try{localStorage.clear()}catch(e){} return 1 })()');
  // 播种：自定义接口 + 一个存档 + 两组阈值，便于看摘要
  await cdp.eval(`(function(){
    localStorage.setItem(${JSON.stringify(LS_SETTINGS)}, JSON.stringify({
      channel: { channel:'custom', baseUrl:'https://api.main.com/v1', apiKey:'k', model:'MA',
        authType:'bearer', extraHeaders:'', extraBody:'', temperature:0, maxTokens:2048, timeoutMs:60000,
        maxRetries:2, concurrency:3, passMode:'two-pass', recognitionEngine:'cloud', recogCompat:false, rememberKey:true },
      grading: { questions:[], materials:{}, confidenceThreshold:0.75, rounding:0.5, subject:'', stage:'' },
      stats: { passLine:0.6, excellentLine:0.85, weakThreshold:0.6, minQuestions:2, histBuckets:6 }
    }));
    return 1;
  })()`);
  await cdp.eval('location.reload()');
  await sleep(2400);

  let failures = 0;
  const check = (name, ok, detail) => {
    console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail === undefined ? '' : '  ' + JSON.stringify(detail)));
    if (!ok) failures++;
  };
  const goSettings = () => cdp.eval('(function(){ document.querySelector(\'.module-tab[data-module="settings"]\').click(); return 1 })()');
  await goSettings();
  await sleep(400);

  console.log('\n一级页签');
  const t0 = await cdp.eval(`(function(){
    var tabs = Array.from(document.querySelectorAll('#settingsTabs .tab'));
    var panes = Array.from(document.querySelectorAll('.module[data-module="settings"] .tab-pane'));
    return { names: tabs.map(function(t){ return t.dataset.tab }),
      active: tabs.filter(function(t){ return t.classList.contains('active') }).map(function(t){ return t.dataset.tab }),
      shown: panes.filter(function(p){ return p.classList.contains('active') }).map(function(p){ return p.dataset.pane }),
      statePane: state.ui.panes.settings };
  })()`);
  check('四个一级页签齐备且默认停在接口', t0.names.join(',') === 'api,look,stats,flow' && t0.active.join() === 'api' && t0.shown.join() === 'api', t0);

  const h0 = await cdp.eval(`(function(){
    var body = document.querySelector('.module[data-module="settings"] .module-body');
    var pane = document.querySelector('.tab-pane[data-pane="api"]');
    return { scroll: Math.round(body.scrollHeight), view: window.innerHeight,
      paneH: Math.round(pane.getBoundingClientRect().height) };
  })()`);
  check('接口页签一屏放得下（收起非默认组时）', h0.paneH < h0.view, h0);

  const t1 = await cdp.eval(`(function(){
    document.querySelector('#settingsTabs .tab[data-tab="stats"]').click();
    var shown = Array.from(document.querySelectorAll('.module[data-module="settings"] .tab-pane'))
      .filter(function(p){ return p.classList.contains('active') }).map(function(p){ return p.dataset.pane });
    return { shown: shown, statePane: state.ui.panes.settings, stored: JSON.parse(localStorage.getItem(${JSON.stringify(PANES_KEY)}) || '{}').settings };
  })()`);
  check('点页签只换面板、不跳模块', t1.shown.join() === 'stats' && t1.statePane === 'stats' && t1.stored === 'stats', t1);

  await cdp.eval('location.reload()');
  await sleep(2400);
  await goSettings();
  await sleep(400);
  const t2 = await cdp.eval(`(function(){
    return document.querySelector('.module[data-module="settings"] .tab-pane.active').dataset.pane;
  })()`);
  check('刷新后回到上次停留的页签', t2 === 'stats', t2);

  console.log('\n当前值摘要');
  const sums = await cdp.eval(`(function(){
    document.querySelector('#settingsTabs .tab[data-tab="api"]').click();
    renderSettingsSummaries();
    var pane = document.querySelector('.tab-pane[data-pane="api"]');
    var g = function(k){ var n = document.querySelector('.set-sum[data-sum="' + k + '"]'); return n ? n.textContent : null };
    return { conn: g('conn'), grade: g('grade'), adv: g('adv'), qch: g('qch'),
      hidden: Array.from(pane.querySelectorAll('.set-group')).filter(function(d){ return !d.open }).map(function(d){ return d.dataset.fold }) };
  })()`);
  // 2.8.x 三卡布局：连接（含模型名）与判分方式常开；高级收起并计数非默认项（种子并发 3≠默认 2）
  check('收起状态也能读到当前配置', sums.conn.indexOf('api.main.com') === 0 && sums.conn.indexOf('MA') > 0
    && sums.conn.indexOf('Key 已记住') > 0
    && sums.grade === '两段判分 · 云端识别 · 思考跟随默认' && sums.adv === '已自定义 1 项'
    && sums.qch.indexOf('关') === 0, sums);
  check('非默认组保持收起', sums.hidden.join(',') === 'adv,qch', sums);

  const live = await cdp.eval(`(function(){
    var i = document.querySelector('#cfgModel');
    i.value = 'qwen3-vl:8b'; i.dispatchEvent(new Event('input', { bubbles:true }));
    i.dispatchEvent(new Event('change', { bubbles:true }));
    var p = document.querySelector('#cfgPassMode');
    p.value = 'single'; p.dispatchEvent(new Event('change', { bubbles:true }));
    return { conn: document.querySelector('.set-sum[data-sum="conn"]').textContent,
      grade: document.querySelector('.set-sum[data-sum="grade"]').textContent };
  })()`);
  check('摘要跟着输入实时变', live.conn.indexOf('qwen3-vl:8b') > 0
    && live.grade === '单次调用 · 云端识别 · 思考跟随默认', live);
  const qchSum = await cdp.eval(`(function(){
    var p = document.querySelector('#cfgPassMode'); p.value = 'two-pass'; p.dispatchEvent(new Event('change', { bubbles:true }));
    state.questionChannel = { enabled:true, rules:[{ qid:'16', profileId:'cpX', name:'本地' }, { qid:'', profileId:'' }] };
    renderSettingsSummaries();
    return document.querySelector('.set-sum[data-sum="qch"]').textContent;
  })()`);
  check('按题接入摘要只数填完的条', qchSum.indexOf('开 · 已填 1 条 · 1 个接入') === 0, qchSum);

  console.log('\n演示通道整组隐藏');
  const demo = await cdp.eval(`(function(){
    document.querySelector('#channelSeg .seg-btn[data-channel="demo"]').click();
    var g = function(k){ var n = document.querySelector('.set-group[data-fold="' + k + '"]'); return n ? { hidden: n.hidden, sum: (n.querySelector('.set-sum')||{}).textContent } : null };
    return { grade: g('grade'), adv: g('adv'), conn: g('conn'), qch: g('qch'),
      customHidden: document.querySelector('#customFields').classList.contains('hidden') };
  })()`);
  check('演示通道隐藏「判分方式」「高级设置」两组', demo.grade.hidden === true && demo.adv.hidden === true && demo.customHidden, demo);
  check('连接摘要改说演示通道', demo.conn.sum.indexOf('演示通道') === 0, demo.conn);
  check('按题接入摘要提示不生效', demo.qch.sum.indexOf('演示通道下不生效') > 0, demo.qch);
  await cdp.eval('(function(){ document.querySelector(\'#channelSeg .seg-btn[data-channel="custom"]\').click(); return 1 })()');
  await sleep(200);
  const back = await cdp.eval(`(function(){
    return { model: document.querySelector('.set-group[data-fold="grade"]').hidden,
      conn: document.querySelector('.set-sum[data-sum="conn"]').textContent };
  })()`);
  check('切回自定义接口两组恢复', back.model === false && back.conn.indexOf('api.main.com') === 0, back);

  console.log('\n连接状态点');
  const dots = await cdp.eval(`(function(){
    function read(){ var d = document.querySelector('#connDot'); return { cls: d.className, t: d.title, aria: d.getAttribute('aria-label') } }
    state.runtime.modelTest = null; renderSettingsSummaries();
    var none = read();
    state.runtime.modelTest = { ok:true, message:'连接成功', time: Date.now() }; renderSettingsSummaries();
    var ok = read();
    state.runtime.modelTest = { ok:false, message:'连接失败，请检查接口地址、模型名称和密钥', time: Date.now() }; renderSettingsSummaries();
    var bad = read();
    state.channel.channel = 'demo'; renderSettingsSummaries();
    var demoDot = read();
    state.channel.channel = 'custom'; renderSettingsSummaries();
    return { none: none, ok: ok, bad: bad, demo: demoDot };
  })()`);
  check('没测过是灰点并写明未测试', dots.none.cls === 'tab-dot' && dots.none.t.indexOf('未测试连接') >= 0, dots.none);
  check('通过是绿点带时间', dots.ok.cls === 'tab-dot ok' && /主模型连接成功（\d\d:\d\d）/.test(dots.ok.t), dots.ok);
  check('失败是红点并给出原因', dots.bad.cls === 'tab-dot bad' && dots.bad.t.indexOf('检查接口地址') > 0, dots.bad);
  check('演示通道是绿点且不谎报时间', dots.demo.cls === 'tab-dot ok' && dots.demo.t.indexOf('不发起外部请求') > 0, dots.demo);
  const onlyOne = await cdp.eval('document.querySelectorAll(".module[data-module=\'settings\'] .tab-dot").length');
  check('状态点只挂在接口页签', onlyOne === 1, onlyOne);

  console.log('\n折叠开合记忆');
  const fold = await cdp.eval(`(function(){
    var d = document.querySelector('.set-group[data-fold="conn"]');
    d.open = false;
    return 1;
  })()`);
  await sleep(300); // toggle 事件是异步派发的，立刻读会拿到 null
  const foldStore = await cdp.eval(`localStorage.getItem(${JSON.stringify(LS_FOLDS)})`);
  check('收起的组写进独立键', foldStore && JSON.parse(foldStore).conn === false, foldStore);
  await cdp.eval('location.reload()');
  await sleep(2400);
  await goSettings();
  await sleep(400);
  const foldBack = await cdp.eval(`(function(){
    var g = {};
    Array.from(document.querySelectorAll('.set-group')).forEach(function(d){ g[d.dataset.fold] = d.open });
    return g;
  })()`);
  check('刷新后恢复上次的开合状态', foldBack.conn === false && foldBack.theme === true && foldBack.zoom === false, foldBack);

  console.log('\n跳转与缺项定位');
  const jump = await cdp.eval(`(function(){
    switchModule('grading');
    goWorkflowStep(1);
    return { module: state.module, pane: state.ui.panes.settings };
  })()`);
  check('流程卡第 1 步跳到接口页签', jump.module === 'settings' && jump.pane === 'api', jump);

  const focus = await cdp.eval(`(function(){
    document.querySelector('.set-group[data-fold="adv"]').open = false;
    state.channel.model = ''; state.channel.baseUrl = '';
    switchModule('grading');
    openChannelSettings();
    var grp = document.querySelector('.set-group[data-fold="conn"]');
    return { pane: state.ui.panes.settings, open: grp.open, focused: document.activeElement && document.activeElement.id };
  })()`);
  check('缺项定位先切页签并展开所在组', focus.pane === 'api' && focus.open === true && focus.focused === 'cfgBaseUrl', focus);

  console.log('\n字段完整性与每页高度');
  const audit = await cdp.eval(`(function(){
    var need = ['channelSeg','channelProfileBar','cfgBaseUrl','cfgApiKey','cfgRememberKey','cfgModel','cfgAuthType',
      'cfgEndpoint','cfgExtraHeaders','cfgExtraBody','cfgTemperature','cfgMaxTokens','cfgTimeout','cfgRetries',
      'cfgConcurrency','cfgPassMode','cfgRecognitionEngine','cfgRecogCompat','recogChannel','cfgRecogBaseUrl',
      'cfgRecogApiKey','cfgRecogModel','qchFold','qchEnabled','qchRules','btnQchAdd','btnTestModel','channelNotice',
      'cfgThinkLevel','cfgThinkStyle','thinkHint',
      'themeSeg','accentSwatches','cfgAccentColor','btnAccentReset','zoomBlock','zoomModeSeg','zoomTiers',
      'btnZoomResetAuto','installerCard','cfgUpdateUrl','btnCheckUpdate','cfgPassLine','cfgExcellentLine',
      'cfgWeakThreshold','cfgMinQuestions','aiDimsSubject','aiDimsList','btnAiDimsReset','workflowFlow'];
    var missing = need.filter(function(id){ return !document.getElementById(id) });
    var dup = need.filter(function(id, i){ return need.indexOf(id) !== i });
    var heights = {};
    var mod = document.querySelector('.module[data-module="settings"]');
    ['api','look','stats','flow'].forEach(function(p){
      mod.querySelector('#settingsTabs .tab[data-tab="' + p + '"]').click();
      var pane = mod.querySelector('.tab-pane[data-pane="' + p + '"]');
      heights[p] = Math.round(pane.getBoundingClientRect().height);
    });
    return { missing: missing, dup: dup, heights: heights, view: window.innerHeight };
  })()`);
  check('50 个关键控件都在页面上', audit.missing.length === 0, audit.missing);
  check('每个页签都渲染出来且在一屏之内', ['api', 'look', 'stats', 'flow']
    .every((p) => audit.heights[p] > 120 && audit.heights[p] < audit.view), audit.heights);

  const errs = await cdp.eval('(function(){ return (window.__errs || []).join(" | ") || "无" })()');
  check('页面无脚本报错', errs === '无', errs);

  cdp.ws.close();
  console.log('\n失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('检查脚本异常:', e.message); process.exit(1); });
