'use strict';

/**
 * 800% 视图缩放 / Ctrl+滚轮 / 识别题号弹窗两栏布局的真实浏览器验证（可选）。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5196
 *   msedge --headless=new --remote-debugging-port=9336 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-zoom-profile http://127.0.0.1:5196/
 *   CDP_PORT=9336 APP_URL=http://127.0.0.1:5196/ node test/zoom-qid-check.js
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9336);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5196/';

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

  const upload = await cdp.eval(`(async () => {
    const c = document.createElement('canvas'); c.width = 800; c.height = 1100;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 800, 1100);
    x.fillStyle = '#111'; x.font = '28px sans-serif'; x.fillText('1. 第一题', 60, 120);
    x.fillText('2. 第二题', 60, 300);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    await addFiles([new File([blob], '竖版卡.png', { type: 'image/png' })]);
    return { files: state.files.length, ratio: +(1100 / 800).toFixed(3) };
  })()`);
  console.log('上传:', JSON.stringify(upload));
  ck(!(upload.files !== 1), '测试卡未上传成功');
  // 切到标注页，确保舞台有真实尺寸
  await cdp.eval(`(function(){
    setActiveFile(state.files[0].id);
    document.querySelector('.module-tab[data-module="intake"]').click();
    const pane = document.querySelector('.tab[data-tab="annotate"]');
    if (pane) pane.click();
    renderAnnotate();
    return true;
  })()`);

  // 1) 视图缩放到 800%
  const zoom = await cdp.eval(`(function(){
    setStageZoom(8, null, 'anno');
    const stage = document.querySelector('#annoStage');
    return {
      zoom: stageZoom('anno'),
      annoLabel: document.querySelector('#annoZoomLabel').textContent,
      omrLabel: document.querySelector('#omrZoomLabel').textContent,
      scrollable: stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight
    };
  })()`);
  console.log('800% 缩放:', JSON.stringify(zoom));
  if (zoom.zoom !== 8 || zoom.annoLabel !== '800%' || zoom.omrLabel !== '100%') {
    throw new Error('800% 缩放未生效或两区未独立');
  }
  ck(!(!zoom.scrollable), '800% 下舞台应可滚动');
  // 2) 普通滚轮不改缩放；Ctrl+滚轮才缩放
  const wheel = await cdp.eval(`(function(){
    const stage = document.querySelector('#annoStage');
    setStageZoom(2, null, 'anno');
    const before = stageZoom('anno');
    stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
    const afterPlain = stageZoom('anno');
    stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
    const afterCtrl = stageZoom('anno');
    return { before, afterPlain, afterCtrl };
  })()`);
  console.log('滚轮逻辑:', JSON.stringify(wheel));
  ck(!(wheel.afterPlain !== wheel.before), '普通滚轮仍在缩放，未解除冲突');
  ck(!(!(wheel.afterCtrl > wheel.before)), 'Ctrl+滚轮未缩放');
  // 3) 识别题号弹窗：两栏 + 图像最大化 + overlay 与图片对齐
  const qid = await cdp.eval(`(function(){
    setStageZoom(1, null, 'anno');
    openQidDetectModal();
    const img = document.querySelector('#qidCropImg');
    const r = img.getBoundingClientRect();
    const overlayEl = document.querySelector('#qidCropOverlay');
    overlayEl.hidden = false; // 初始为 hidden，测量前先显示
    const wrap = document.querySelector('#qidCropWrap').getBoundingClientRect();
    const ov = overlayEl.getBoundingClientRect();
    const card = document.querySelector('.qid-detect-card').getBoundingClientRect();
    const side = document.querySelector('.qid-detect-side').getBoundingClientRect();
    const near = (a, b) => Math.abs(a - b) <= 1.5;
    return {
      imgW: Math.round(r.width), imgH: Math.round(r.height),
      heightRatio: +(r.height / window.innerHeight).toFixed(3),
      cardW: Math.round(card.width),
      sideStartRatio: +((side.left - card.left) / card.width).toFixed(3),
      overlayAligned: near(ov.left, r.left) && near(ov.top, r.top) && near(ov.width, r.width) && near(ov.height, r.height),
      wrapAligned: near(wrap.left, r.left) && near(wrap.width, r.width)
    };
  })()`);
  console.log('题号弹窗:', JSON.stringify(qid));
  ck(!(qid.heightRatio < 0.6), '题号弹窗图像仍过小：高度仅占视口 ' + qid.heightRatio);
  ck(!(!qid.overlayAligned || !qid.wrapAligned), 'overlay/容器未与图片对齐');
  ck(!(qid.sideStartRatio < 0.5), '未形成左右两栏');
  // 4) 放大后的图里拖框，归一化坐标必须准确
  const crop = await cdp.eval(`(function(){
    const img = document.querySelector('#qidCropImg');
    const r = img.getBoundingClientRect();
    qidStartCrop({ button: 0, clientX: r.left + r.width * 0.2, clientY: r.top + r.height * 0.3, preventDefault(){} });
    qidMoveCrop({ clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.6, preventDefault(){} });
    qidEndCrop();
    const reg = qidDetectState.regions[qidDetectState.regions.length - 1];
    return { x: +reg.rect.x.toFixed(3), y: +reg.rect.y.toFixed(3), w: +reg.rect.w.toFixed(3), h: +reg.rect.h.toFixed(3) };
  })()`);
  console.log('放大后框选坐标:', JSON.stringify(crop));
  if (Math.abs(crop.x - 0.2) > 0.02 || Math.abs(crop.y - 0.3) > 0.02
    || Math.abs(crop.w - 0.3) > 0.02 || Math.abs(crop.h - 0.3) > 0.02) {
    throw new Error('两栏布局后框选坐标错位：' + JSON.stringify(crop));
  }

  console.log('\n通过 ' + checks + ' 项，失败 0 项：800% 缩放、Ctrl+滚轮、题号弹窗两栏放大与框选坐标均正确。');
  process.exit(0);
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
