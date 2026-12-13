'use strict';

/**
 * 缩放不错位 / 旋转不错位 / 多选批量旋转 的真实浏览器端到端验证。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5188
 *   msedge --headless=new --remote-debugging-port=9222 ...
 *   CDP_PORT=9222 APP_URL=http://127.0.0.1:5188/ node test/zoom-rotate-check.js
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
// Node 22 内置全局 WebSocket，无需第三方 ws 模块。
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5188/';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    require('http').get(url, (res) => {
      let t = ''; res.on('data', (c) => t += c); res.on('end', () => resolve(JSON.parse(t)));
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
  async eval(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  }
}

// 断言计数：这些套件以前只 print 一句散文汇总，门禁的「零断言即不通过」会把它们
// 全读成假绿灯（2026-12-11 浏览器档首跑实测）。ck() 让每条断言自己报数。
let checks = 0;
function ck(cond, msg) { if (!cond) throw new Error(msg); checks++; return true; }

(async () => {
  const targets = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = targets.find((t) => t.type === 'page' && (t.url === APP_URL || t.url.startsWith('about:blank')))
    || targets.find((t) => t.type === 'page');
  ck(!(!page), '未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await new Promise((r) => setTimeout(r, 2000));
  await cdp.eval(`(function(){ try { localStorage.clear(); } catch(e) {} return true; })()`);
  await cdp.eval('location.reload()');
  await new Promise((r) => setTimeout(r, 2000));

  // 上传两张测试卡
  const upload = await cdp.eval(`(async () => {
    async function makeFile(label) {
      const c = document.createElement('canvas'); c.width = 600; c.height = 800;
      const x = c.getContext('2d'); x.fillStyle='#fff'; x.fillRect(0,0,600,800);
      x.fillStyle='#000'; x.font='40px sans-serif'; x.fillText(label, 40, 100);
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      return new File([blob], label + '.png', {type:'image/png'});
    }
    await addFiles([await makeFile('A卡'), await makeFile('B卡')]);
    return {files: state.files.length, names: state.files.map(f=>f.name)};
  })()`);
  console.log('上传:', JSON.stringify(upload));

  // 1) 缩放不错位：放大到 2x，用鼠标在 overlay 特定比例位置画框，验证归一化坐标
  const zoomResult = await cdp.eval(`(async () => {
    setActiveFile(state.files[0].id);
    document.querySelector('.module-tab[data-module="intake"]').click();
    const pane = document.querySelector('.tab[data-tab="annotate"]');
    if (pane) pane.click();
    // 标注底稿指向第一份，且必须已点选题号才能画框
    const g0 = buildGroups()[0];
    state.annotate.groupId = g0.id;
    state.annotate.activeQid = (state.grading.questions[0] && state.grading.questions[0].id) || 'Q1';
    renderAnnotate();
    setStageZoom(2, null, 'anno');
    const overlay = document.querySelector('#annoOverlay');
    const r = overlay.getBoundingClientRect();
    // 模拟在 overlay 的 (10%,20%)→(40%,60%) 画框
    const p1 = {clientX: r.left + r.width*0.10, clientY: r.top + r.height*0.20};
    const p2 = {clientX: r.left + r.width*0.40, clientY: r.top + r.height*0.60};
    onAnnoMouseDown({clientX:p1.clientX, clientY:p1.clientY, target:overlay, preventDefault(){}});
    onAnnoMouseMove({clientX:p2.clientX, clientY:p2.clientY, preventDefault(){}});
    onAnnoMouseUp({clientX:p2.clientX, clientY:p2.clientY, preventDefault(){}});
    const regs = annoCurrentRegions();
    const box = regs[regs.length-1];
    return {zoom: stageZoom('anno'), dispW: Math.round(r.width), count: regs.length,
      x:box && +box.x.toFixed(3), y:box && +box.y.toFixed(3), w:box && +box.w.toFixed(3), h:box && +box.h.toFixed(3),
      label: document.querySelector('#annoZoomLabel').textContent};
  })()`);
  console.log('缩放画框:', JSON.stringify(zoomResult));
  ck(!(zoomResult.zoom !== 2 || zoomResult.label !== '200%'), '缩放未生效');
  if (Math.abs(zoomResult.x - 0.10) > 0.02 || Math.abs(zoomResult.y - 0.20) > 0.02
    || Math.abs(zoomResult.w - 0.30) > 0.02 || Math.abs(zoomResult.h - 0.40) > 0.02) {
    throw new Error('缩放后画框坐标错位：期望 0.10/0.20/0.30/0.40，实际 ' + JSON.stringify(zoomResult));
  }

  // 复位后坐标不变
  const resetCheck = await cdp.eval(`(function(){
    const before = JSON.stringify(annoCurrentRegions());
    setStageZoom(1, null, 'anno');
    return {same: JSON.stringify(annoCurrentRegions()) === before, zoom: stageZoom('anno')};
  })()`);
  console.log('复位坐标不变:', JSON.stringify(resetCheck));
  ck(!(!resetCheck.same), '缩放复位后标注坐标被改变');
  // 2) 旋转不错位：记录旋转前标注坐标与图片宽高，右转 90°，验证坐标按公式变换、宽高交换
  const rot = await cdp.eval(`(async () => {
    const f = state.files[0];
    const before = JSON.parse(JSON.stringify(annoCurrentRegions()));
    const oldW = f.width, oldH = f.height;
    await rotateSelectedFiles(90);
    const after = annoCurrentRegions();
    const b = before[before.length-1], a = after[after.length-1];
    return {
      rotation: f.rotation,
      swapped: Math.abs(f.width - oldH) <= 2 && Math.abs(f.height - oldW) <= 2,
      before: {x:+b.x.toFixed(3), y:+b.y.toFixed(3), w:+b.w.toFixed(3), h:+b.h.toFixed(3)},
      after: {x:+a.x.toFixed(3), y:+a.y.toFixed(3), w:+a.w.toFixed(3), h:+a.h.toFixed(3)},
      expect: {x:+(1-(b.y+b.h)).toFixed(3), y:+b.x.toFixed(3), w:+b.h.toFixed(3), h:+b.w.toFixed(3)}
    };
  })()`);
  console.log('旋转坐标:', JSON.stringify(rot));
  ck(!(!rot.swapped), '旋转后宽高未交换');
  if (Math.abs(rot.after.x - rot.expect.x) > 0.02 || Math.abs(rot.after.y - rot.expect.y) > 0.02
    || Math.abs(rot.after.w - rot.expect.w) > 0.02 || Math.abs(rot.after.h - rot.expect.h) > 0.02) {
    throw new Error('旋转后标注坐标未同步变换：' + JSON.stringify(rot));
  }

  // 3) 多选批量旋转：Ctrl 点选两张，全部旋转，验证两张 rotation 都变
  const multi = await cdp.eval(`(async () => {
    const ids = state.files.map(f=>f.id);
    state.intakeSelection = ids.slice();
    const before = state.files.map(f=>f.rotation||0);
    await rotateSelectedFiles(-90);
    const after = state.files.map(f=>f.rotation||0);
    return {before, after, count: state.files.length};
  })()`);
  console.log('多选批量旋转:', JSON.stringify(multi));
  if (multi.after.some((r,i) => r !== ((multi.before[i]-90)%360+360)%360)) {
    throw new Error('多选批量旋转未对全部文件生效：' + JSON.stringify(multi));
  }

  // 4) rotation 随任务快照存档：manifest 中应带旋转角度
  const persisted = await cdp.eval(`(function(){
    const m = window.TaskArchive.buildManifest(state, {id:'t1', examName:'旋转测试'});
    return m.files.map(f => f.rotation);
  })()`);
  console.log('快照 rotation:', JSON.stringify(persisted));
  ck(!(!persisted.every((r) => typeof r === 'number')), 'rotation 未随任务快照存档');
  const errors = await cdp.eval(`(function(){ return window.__pageErrors || []; })()`);
  console.log('页面错误:', Array.isArray(errors) && errors.length ? errors.join(' | ') : '无');
  console.log('\n✅ 通过 ' + checks + ' 项，失败 0 项：缩放不错位、复位坐标不变、旋转坐标同步变换、多选批量旋转、rotation 存档均正常');
  cdp.ws.close();
})().catch((e) => { console.error('❌ 失败：' + (e && e.message ? e.message : e)); process.exit(1); });
