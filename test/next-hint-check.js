'use strict';

/**
 * 下一步便利贴专项（1.0.28）。
 *
 * 运行方式：
 *   RUN_TEST=next-hint-check.js RUN_PORT=5357 RUN_CDP=9357 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 初始不显示；showNextHint 后显示且写明去哪板块做什么；
 *   2) 同时只显示一张，新提示替换旧的；同一条不重复弹；
 *   3) 「去这里」复用 goWorkflowStep 跳到流程图对应模块；
 *   4) 「这条不用再提醒」持久化，刷新后同类提示不再弹；
 *   5) 关闭只关当前这一张，不影响后续提示；
 *   6) 静态醒目保留、动态光晕已回退。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9357);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5357/';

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
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.dialogs = []; this.dialogAccept = true; }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.method === 'Page.javascriptDialogOpening') {
        c.dialogs.push(msg.params.message);
        c.send('Page.handleJavaScriptDialog', { accept: c.dialogAccept }).catch(() => {});
        return;
      }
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

const HINT = `(function(){
  var box = document.getElementById('nextHint');
  return JSON.stringify({
    hidden: box.hidden,
    visible: Array.from(document.querySelectorAll('.next-hint')).filter(function(x){ return !x.hidden && x.getClientRects().length > 0; }).length,
    target: document.getElementById('nhTarget').textContent,
    action: document.getElementById('nhAction').textContent,
    step: box.dataset.step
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
  await cdp.eval(`localStorage.removeItem('answer-sheet-grader.hint-dismissed.v1'); location.reload(); true`);
  // 固定等 500ms 在机器忙时会读到还没建好的 DOM（#nextHint 为 null → 整条套件崩），
  // 改成轮询到「文档就绪 + 便利贴元素存在 + state 已定义」为止。
  for (let i = 0; i < 60; i++) {
    const ready = await cdp.eval(`document.readyState === 'complete' && !!document.getElementById('nextHint') && typeof state !== 'undefined'`);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  // 演示通道阅卷前有确认弹窗：脚本里一律按「仍要演示」处理，避免原生弹窗卡住 CDP
  await cdp.eval('window.__confirmReal = window.confirm; window.confirm = function(){ return true; }; true');

  console.log('\n[显示与内容]');
  let h = JSON.parse(await cdp.eval(HINT));
  check('初始不显示便利贴', h.hidden === true, h);

  await cdp.eval(`showNextHint('imported'); true`);
  h = JSON.parse(await cdp.eval(HINT));
  check('关键节点弹出且写明板块与操作', !h.hidden && /识别题号/.test(h.target) && h.action.length > 8, h);
  check('同时只有一张便利贴', h.visible === 1, h);

  await cdp.eval(`showNextHint('imported'); true`);
  const same = JSON.parse(await cdp.eval(HINT));
  check('同一条提示不重复弹', same.target === h.target && !same.hidden, same);

  await cdp.eval(`showNextHint('graded'); true`);
  h = JSON.parse(await cdp.eval(HINT));
  check('新提示替换旧的', /评分结果/.test(h.target) && h.visible === 1, h);

  console.log('\n[去这里跳转：确认态 / 5 秒保留 / 就近定位]');
  await cdp.eval(`(function(){
    switchModule('grading');
    showNextHint('qidDone');
    document.getElementById('nhGo').click();
    return true;
  })()`);
  const confirming = JSON.parse(await cdp.eval(`(function(){
    var box = document.getElementById('nextHint');
    var go = document.getElementById('nhGo');
    return JSON.stringify({
      hidden: box.hidden, action: document.getElementById('nhAction').textContent,
      goDisabled: go.disabled, goText: go.textContent, module: state.module
    });
  })()`));
  check('确认态便利贴不消失且按钮防连点', !confirming.hidden && /正在前往/.test(confirming.action)
    && confirming.goDisabled && confirming.module === 'grading', confirming);

  await new Promise((r) => setTimeout(r, 600));
  const arrived = JSON.parse(await cdp.eval(`(function(){
    var box = document.getElementById('nextHint');
    return JSON.stringify({
      hidden: box.hidden, module: state.module, pane: state.ui.panes.intake,
      target: document.getElementById('nhTarget').textContent,
      following: box.classList.contains('nh-following'),
      action: document.getElementById('nhAction').textContent
    });
  })()`));
  check('0.4 秒后跳转到目标模块且便利贴保留', !arrived.hidden && arrived.module === 'intake'
    && arrived.pane === 'annotate' && /已到/.test(arrived.target), arrived);
  check('目标在当前页时贴到按钮旁', arrived.following, arrived);
  const noArrow = JSON.parse(await cdp.eval(`(function(){
    var b = document.getElementById('nextHint');
    return JSON.stringify({ pointing: b.classList.contains('nh-nav-pointing') });
  })()`));
  check('贴按钮时无导航箭头', !noArrow.pointing, noArrow);

  await new Promise((r) => setTimeout(r, 2000));
  const still = JSON.parse(await cdp.eval(`(function(){
    return JSON.stringify({ hidden: document.getElementById('nextHint').hidden });
  })()`));
  check('到达后 2 秒仍显示（5 秒保留）', !still.hidden, still);

  await new Promise((r) => setTimeout(r, 3200));
  const faded = JSON.parse(await cdp.eval(`(function(){
    return JSON.stringify({ hidden: document.getElementById('nextHint').hidden });
  })()`));
  check('5 秒后自动淡出', faded.hidden, faded);

  console.log('\n[点目标按钮提前收起]');
  await cdp.eval(`(function(){
    switchModule('grading');
    showNextHint('applied');
    document.getElementById('nhGo').click();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  await cdp.eval(`document.getElementById('btnRun').click(); true`);
  await new Promise((r) => setTimeout(r, 300));
  const targetClicked = JSON.parse(await cdp.eval(`(function(){
    return JSON.stringify({ hidden: document.getElementById('nextHint').hidden });
  })()`));
  check('点目标按钮后便利贴提前收起', targetClicked.hidden, targetClicked);

  console.log('\n[不再提醒持久化]');
  await cdp.eval(`showNextHint('tplSaved'); document.getElementById('nhDismiss').click(); true`);
  await cdp.eval(`location.reload(); true`);
  await new Promise((r) => setTimeout(r, 500));
  const dismissed = JSON.parse(await cdp.eval(`(function(){
    showNextHint('tplSaved');
    var box = document.getElementById('nextHint');
    var stored = JSON.parse(localStorage.getItem('answer-sheet-grader.hint-dismissed.v1') || '{}');
    return JSON.stringify({ hidden: box.hidden, stored: !!stored.tplSaved });
  })()`));
  check('标记不再提醒后刷新也不再弹', dismissed.hidden && dismissed.stored, dismissed);
  await cdp.eval(`showNextHint('graded'); true`);
  const other = JSON.parse(await cdp.eval(HINT));
  check('不影响其它提示', !other.hidden, other);

  console.log('\n[关闭行为]');
  await cdp.eval(`document.getElementById('nhClose').click(); true`);
  const closed = JSON.parse(await cdp.eval(HINT));
  check('关闭只关当前一张', closed.hidden, closed);
  await cdp.eval(`showNextHint('applied'); true`);
  const reopened = JSON.parse(await cdp.eval(HINT));
  check('关闭后仍可显示新提示', !reopened.hidden && /试卷批改/.test(reopened.target), reopened);

  console.log('\n[第二段：跨模块跟随三态]');
  // 目标在别的模块 → near-nav，贴左侧导航旁，短文案
  await cdp.eval(`(function(){
    hideNextHint(true);
    switchModule('grading');
    applyPane('grading', 'cards');
    showNextHint('qidDone'); // 目标 intake/annotate
    return true;
  })()`);
  const navState = JSON.parse(await cdp.eval(`(function(){
    var box = document.getElementById('nextHint');
    return JSON.stringify({
      state: hintState, following: box.classList.contains('nh-following'),
      target: document.getElementById('nhTarget').textContent,
      action: document.getElementById('nhAction').textContent,
      left: box.style.left, top: box.style.top
    });
  })()`));
  check('目标在别的模块时进入 near-nav', navState.state === 'near-nav', navState);
  check('贴左侧导航旁且用短文案', navState.following && /^去 /.test(navState.target)
    && navState.action.length < 40 && !!navState.left, navState);
  const navLook = JSON.parse(await cdp.eval(`(function(){
    var b = document.getElementById('nextHint');
    return JSON.stringify({ pointing: b.classList.contains('nh-nav-pointing'), emphasize: b.classList.contains('nh-emphasize') });
  })()`));
  check('导航旁显示指向箭头并短暂高亮', navLook.pointing && navLook.emphasize, navLook);
  await new Promise((r) => setTimeout(r, 1100));
  const afterEmph = JSON.parse(await cdp.eval(`(function(){
    var b = document.getElementById('nextHint');
    return JSON.stringify({ pointing: b.classList.contains('nh-nav-pointing'), emphasize: b.classList.contains('nh-emphasize') });
  })()`));
  check('1 秒后高亮收起但箭头保留', afterEmph.pointing && !afterEmph.emphasize, afterEmph);

  // 用户自己点导航到错模块 → wrong-module，停留 + 走错提示
  await cdp.eval(`switchModule('settings'); true`);
  const wrong = JSON.parse(await cdp.eval(`(function(){
    var box = document.getElementById('nextHint');
    return JSON.stringify({
      state: hintState, hidden: box.hidden,
      target: document.getElementById('nhTarget').textContent,
      goEnabled: !document.getElementById('nhGo').disabled,
      left: box.style.left, top: box.style.top
    });
  })()`));
  check('点错模块进入 wrong-module 且不消失', wrong.state === 'wrong-module' && !wrong.hidden, wrong);
  check('走错模块文案提示并保留纠正入口', /走错啦/.test(wrong.target) && wrong.goEnabled, wrong);
  check('走错模块时位置停在导航旁', wrong.left === navState.left && wrong.top === navState.top, { wrong, navState });

  // 用户自己点到正确模块 → near-target，启动 5 秒计时
  const before = Date.now();
  await cdp.eval(`(function(){ switchModule('intake'); applyPane('intake', 'annotate'); return true; })()`);
  const arrived2 = JSON.parse(await cdp.eval(`(function(){
    return JSON.stringify({ state: hintState, hidden: document.getElementById('nextHint').hidden });
  })()`));
  check('自己走到目标模块转 near-target', arrived2.state === 'near-target' && !arrived2.hidden, arrived2);
  await new Promise((r) => setTimeout(r, 5200));
  const timedOut = JSON.parse(await cdp.eval(`(function(){
    return JSON.stringify({ hidden: document.getElementById('nextHint').hidden });
  })()`));
  check('到达目标后启动 5 秒计时并淡出', timedOut.hidden, timedOut);

  // 自己点导航到错模块，不启动计时，长时间不消失
  await cdp.eval(`(function(){
    hideNextHint(true);
    switchModule('grading');
    showNextHint('qidDone');
    switchModule('settings');
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 5600));
  const noTimer = JSON.parse(await cdp.eval(`(function(){
    var box = document.getElementById('nextHint');
    return JSON.stringify({ state: hintState, hidden: box.hidden });
  })()`));
  check('自己走错模块不启动计时，5 秒后仍在', noTimer.state === 'wrong-module' && !noTimer.hidden, noTimer);

  console.log('\n[移动端不跟随]');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 1, mobile: true });
  await cdp.eval(`(function(){
    var raw = JSON.parse(localStorage.getItem('answer-sheet-grader.hint-dismissed.v1') || '{}');
    delete raw.tplSaved;
    localStorage.setItem('answer-sheet-grader.hint-dismissed.v1', JSON.stringify(raw));
    hideNextHint(true);
    switchModule('intake');
    applyPane('intake', 'annotate');
    showNextHint('tplSaved');
    return true;
  })()`);
  const mobile = JSON.parse(await cdp.eval(`(function(){
    var box = document.getElementById('nextHint');
    return JSON.stringify({ following: box.classList.contains('nh-following'), hidden: box.hidden });
  })()`));
  check('移动端窄屏维持底部固定不跟随', !mobile.hidden && !mobile.following, mobile);
  await cdp.send('Emulation.clearDeviceMetricsOverride');

  console.log('\n[全部应用：全取消仍提示 + 同大题材料合并确认]');
  // 「全部应用」先过一张应用内确认卡（U3），材料覆盖才用原生 confirm。
  // 本套件为统计弹窗次数需真实 confirm，这里撤掉上面的桩，交给 CDP 处理。
  await cdp.eval('(function(){ if (window.__confirmReal) window.confirm = window.__confirmReal; return typeof window.confirm === "function"; })()');
  const acceptApplyCard = async () => {
    for (let i = 0; i < 20; i++) {
      if (await cdp.eval(`(function(){ var m = document.getElementById('confirmCardMask'); return !!(m && !m.hidden); })()`)) {
        await cdp.eval(`document.getElementById('confirmCardOk').click(); true`);
        return true;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };
  const setupDup = `(function(){
    hideNextHint(true);
    state.grading.questions = [
      {id:'16(1)',label:'',type:'ai',points:2,standard:'',rubric:{text:''}},
      {id:'16(2)',label:'',type:'ai',points:2,standard:'',rubric:{text:''}}
    ];
    state.grading.materials = { '16': '已有材料' };
    state.assistant.drafts = [
      {id:'d1',qid:'16(1)',material:'新材料一',answer:'答1',rubric:'要点1',applied:false,createdAt:1},
      {id:'d2',qid:'16(2)',material:'新材料二',answer:'答2',rubric:'要点2',applied:false,createdAt:2}
    ];
    switchModule('assistant'); renderAssistant(); return true;
  })()`;
  // 全部点确定：同 base 材料只确认一次（1 次而不是 2 次）
  cdp.dialogAccept = true; cdp.dialogs.length = 0;
  await cdp.eval(setupDup);
  await cdp.eval(`document.getElementById('btnAssistantApplyAll').click(); true`);
  await acceptApplyCard();
  await new Promise((r) => setTimeout(r, 700));
  const accepted = JSON.parse(await cdp.eval(`(function(){
    var b = document.getElementById('nextHint');
    return JSON.stringify({ dialogs: ${cdp.dialogs.length}, hidden: b.hidden, key: activeHintKey,
      applied: (state.assistant.drafts||[]).filter(function(d){return d.applied;}).length });
  })()`));
  check('同大题材料只弹一次覆盖确认', accepted.dialogs === 1, accepted);
  check('全部确定后正常应用并提示', !accepted.hidden && accepted.key === 'applied' && accepted.applied === 2, accepted);

  // 题目清单为空（1.2.1 起不自动新增题目）：0 条应用、不弹覆盖窗，但下一步提示仍要出
  cdp.dialogAccept = false; cdp.dialogs.length = 0;
  await cdp.eval(`(function(){
    hideNextHint(true);
    state.grading.questions = [];
    state.grading.materials = {};
    state.assistant.drafts = [
      {id:'d1',qid:'16(1)',material:'新材料一',answer:'答1',rubric:'要点1',applied:false,createdAt:1},
      {id:'d2',qid:'16(2)',material:'新材料二',answer:'答2',rubric:'要点2',applied:false,createdAt:2}
    ];
    switchModule('assistant'); renderAssistant(); return true;
  })()`);
  await cdp.eval(`document.getElementById('btnAssistantApplyAll').click(); true`);
  await acceptApplyCard();
  await new Promise((r) => setTimeout(r, 700));
  const denied = JSON.parse(await cdp.eval(`(function(){
    var b = document.getElementById('nextHint');
    return JSON.stringify({ dialogs: ${cdp.dialogs.length}, hidden: b.hidden, key: activeHintKey,
      applied: (state.assistant.drafts||[]).filter(function(d){return d.applied;}).length });
  })()`));
  check('题目清单为空时整条跳过、不新增题目', denied.applied === 0 && denied.dialogs === 0, denied);
  check('全部取消（0 条应用）仍提示下一步', !denied.hidden && denied.key === 'applied', denied);
  cdp.dialogAccept = true;

  console.log('\n[与静态醒目的关系]');
  const style = JSON.parse(await cdp.eval(`(function(){
    var css = Array.from(document.styleSheets).map(function(s){ try { return Array.from(s.cssRules).map(function(r){ return r.cssText; }).join(' '); } catch(e){ return ''; } }).join(' ');
    return JSON.stringify({ staticNext: css.indexOf('.btn-next') >= 0, glow: css.indexOf('is-glowing') >= 0 });
  })()`));
  check('静态醒目保留且无动态光晕', style.staticNext && !style.glow, style);

  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
