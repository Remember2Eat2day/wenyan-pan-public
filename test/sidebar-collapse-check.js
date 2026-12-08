'use strict';

/**
 * 三页侧栏折叠的真实浏览器验证（可选）。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5198
 *   msedge --headless=new --remote-debugging-port=9338 --user-data-dir=%TEMP%\asg-sidebar-profile http://127.0.0.1:5198/
 *   CDP_PORT=9338 APP_URL=http://127.0.0.1:5198/ node test/sidebar-collapse-check.js
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9338);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5198/';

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const targets = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = targets.find((t) => t.type === 'page' && (t.url === APP_URL || t.url.startsWith('about:blank')))
    || targets.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await sleep(2000);
  await cdp.eval(`(function(){ try { localStorage.clear(); } catch(e) {} return true; })()`);
  await cdp.eval('location.reload()');
  await sleep(2000);

  const snap = (scope) => cdp.eval(`(function(){
    const scope = ${JSON.stringify(scope)};
    const box = document.querySelector('.side-collapsible[data-side-scope="' + scope + '"]');
    const btn = document.querySelector('.sidebar-toggle[data-sidebar-toggle="' + scope + '"]');
    const side = box && box.querySelector('.sidebar, .assistant-side');
    const work = box && box.querySelector('.workspace, .assistant-chat-panel');
    const iconSpan = btn && btn.querySelector('.sidebar-toggle-icon');
    return {
      collapsed: !!(box && box.classList.contains('sidebar-collapsed')),
      sideW: side ? Math.round(side.getBoundingClientRect().width) : -1,
      workW: work ? Math.round(work.getBoundingClientRect().width) : -1,
      expanded: btn ? btn.getAttribute('aria-expanded') : null,
      label: btn ? btn.getAttribute('aria-label') : null,
      iconTransform: iconSpan ? getComputedStyle(iconSpan).transform : null,
      tip: btn ? btn.dataset.tip : null,
      stored: (function(){ try { return localStorage.getItem('answer-sheet-grader.sidebar.' + scope); } catch(e) { return null; } })()
    };
  })()`);

  const clickToggle = (scope) => cdp.eval(`(function(){
    document.querySelector('.sidebar-toggle[data-sidebar-toggle="${scope}"]').click();
    return true;
  })()`);

  const switchTo = (module) => cdp.eval(`(function(){
    document.querySelector('.module-tab[data-module="${module}"]').click();
    return true;
  })()`);

  let failures = 0;
  const check = (name, ok, detail) => {
    console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ' + detail : ''));
    if (!ok) failures++;
  };

  console.log('默认状态（应全部展开 100%）');
  for (const scope of ['intake', 'grading', 'assistant']) {
    await switchTo(scope);
    const s = await snap(scope);
    check(scope + ' 默认展开', !s.collapsed && s.expanded === 'true' && s.sideW > 200,
      JSON.stringify(s));
  }

  console.log('\n逐页折叠：宽度归零 + 主区扩展 + 图标翻转 + 状态持久化');
  for (const scope of ['intake', 'grading', 'assistant']) {
    await switchTo(scope === 'grading' ? 'grading' : (scope === 'intake' ? 'intake' : 'assistant'));
    const before = await snap(scope);
    await clickToggle(scope);
    await sleep(450);
    const after = await snap(scope);
    check(scope + ' 折叠后侧栏归零', after.collapsed && after.sideW <= 1,
      `before=${before.sideW} after=${after.sideW}`);
    check(scope + ' 折叠后主区变宽', after.workW > before.workW,
      `${before.workW} -> ${after.workW}`);
    check(scope + ' 折叠后 aria/图标/提示更新',
      after.expanded === 'false' && after.label.indexOf('展开侧边栏') === 0
      && after.iconTransform === 'matrix(-1, 0, 0, -1, 0, 0)' && after.tip.indexOf('展开') === 0,
      JSON.stringify(after));
    check(scope + ' localStorage 独立记录', after.stored === '1', 'stored=' + after.stored);

    await clickToggle(scope);
    await sleep(450);
    const restore = await snap(scope);
    check(scope + ' 再点恢复', !restore.collapsed && restore.sideW === before.sideW,
      `restored=${restore.sideW}`);
  }

  console.log('\n每页独立：折叠 intake 不影响 grading / assistant');
  await switchTo('intake');
  await clickToggle('intake');
  await sleep(450);
  const indep = {
    intake: await snap('intake'),
    grading: await snap('grading'),
    assistant: await snap('assistant')
  };
  check('intake 折叠', indep.intake.collapsed, JSON.stringify(indep.intake));
  check('grading 未受影响', !indep.grading.collapsed, JSON.stringify(indep.grading));
  check('assistant 未受影响', !indep.assistant.collapsed, JSON.stringify(indep.assistant));

  console.log('\n试卷批改进度区常驻：折叠侧栏后按钮与进度仍可见');
  await switchTo('grading');
  const stripCheck = await cdp.eval(`(function(){
    document.querySelector('.sidebar-toggle[data-sidebar-toggle="grading"]').click();
    const strip = document.querySelector('#runStrip');
    const btn = document.querySelector('#btnRun');
    const prog = document.querySelector('#runProgress');
    const side = document.querySelector('#gradingSidebar');
    const r = btn.getBoundingClientRect();
    return {
      stripInWorkspace: !!strip && !!document.querySelector('.module[data-module="grading"] .workspace #runStrip'),
      btnVisible: r.width > 0 && r.height > 0,
      progressInStrip: !!strip && !!strip.querySelector('#runProgress'),
      progressNotInSidebar: !side || !side.querySelector('#runProgress'),
      stored: (function(){ try { return localStorage.getItem('answer-sheet-grader.sidebar.grading'); } catch(e) { return null; } })()
    };
  })()`);
  console.log('  常驻条:', JSON.stringify(stripCheck));
  check('常驻条位于 workspace 内', stripCheck.stripInWorkspace);
  check('按钮折叠后仍可见', stripCheck.btnVisible);
  check('进度条在常驻条内且不在侧栏', stripCheck.progressInStrip && stripCheck.progressNotInSidebar);
  check('grading 折叠被独立记录', stripCheck.stored === '1', 'stored=' + stripCheck.stored);

  console.log('\n刷新后保持折叠状态');
  await cdp.eval('location.reload()');
  await sleep(2000);
  const persisted = {
    intake: await snap('intake'),
    grading: await snap('grading'),
    assistant: await snap('assistant')
  };
  check('刷新后 intake 保持折叠', persisted.intake.collapsed, JSON.stringify(persisted.intake));
  check('刷新后 grading 保持折叠', persisted.grading.collapsed, JSON.stringify(persisted.grading));
  check('刷新后 assistant 仍展开', !persisted.assistant.collapsed, JSON.stringify(persisted.assistant));

  cdp.ws.close();
  console.log('\n失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
