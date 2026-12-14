'use strict';

/**
 * 评阅情况姓名检索 + 流程按钮醒目化的真实浏览器验证（可选）。
 * 推荐通过临时 runner 执行：
 *   RUN_TEST=sheet-search-qid-state-check.js RUN_PORT=5335 RUN_CDP=9335 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 按姓名 / 班级 / 原文件名模糊筛选，多页卷整组保留；
 *   2) 清空搜索、无结果提示、匹配计数、当前选中态不被搜索改写；
 *   3) 识别题号按钮：导入后 btn-next，识别成功/应用后 btn-quiet；
 *   4) P0/P1 静态分级按钮 class 齐备，且不修改 disabled 语义。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9335);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5335/';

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
  await sleep(2200);

  let failures = 0;
  const check = (name, ok, detail) => {
    console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ' + detail : ''));
    if (!ok) failures++;
  };
  // 搜索框走 200ms 防抖，派发后要等重绘完成再取值
  const setSearch = async (value) => {
    await cdp.eval(`(function(){
      const inp = document.querySelector('#sheetNameSearch');
      inp.value = ${JSON.stringify(value)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(400);
  };
  const snap = () => cdp.eval(`(function(){
    return {
      names: Array.from(document.querySelectorAll('#sheetList .sheet-name')).map((x) => x.textContent),
      hint: document.querySelector('#cardsHint').textContent,
      empty: (document.querySelector('#sheetList .empty') || {}).textContent || '',
      activeFileId: state.activeFileId,
      scoreStudentId: state.scoreStudentId,
      activeName: (document.querySelector('#sheetList .sheet-item.active .sheet-name') || {}).textContent || null
    };
  })()`);

  console.log('准备：两份答卷，其中张三为跨页两份（2.2.3 起列表行＝份）');
  await cdp.eval(`(function(){
    document.querySelector('.module-tab[data-module="grading"]').click();
    document.querySelector('#gradingTabs .tab[data-tab="cards"]').click();
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    const mk = (id, name, who, extra) => Object.assign({
      id, name, dataUrl: png, thumb: png, status: 'done', logs: [],
      columnCount: 1, columnConfidence: 0, columnImages: [],
      result: { grade: '高三', className: '1班', studentName: who }
    }, extra || {});
    state.files = [
      mk('A', '张三_p1.png', '张三'),
      mk('A2', '张三_p2.png', '张三', { continuation: true }),
      mk('B', '李四_B卷.png', '李四')
    ];
    state.activeFileId = 'B';
    state.scoreStudentId = 'A';
    renderSheetList();
    return true;
  })()`);

  let s = await snap();
  check('初始显示两份（张三的两页合成一行）', s.names.length === 2, JSON.stringify(s.names));
  check('当前选中态在 B', s.activeFileId === 'B' && s.activeName === '高三 1班 李四', JSON.stringify(s));

  console.log('\n姓名筛选：按份命中');
  await setSearch('张三');
  s = await snap();
  check('只显示张三一份', s.names.length === 1 && s.names[0].indexOf('张三') >= 0, JSON.stringify(s.names));
  check('提示显示匹配 1 份', s.hint.indexOf('匹配 1 份') >= 0, s.hint);
  check('搜索不改写选中态', s.activeFileId === 'B' && s.scoreStudentId === 'A', JSON.stringify(s));

  console.log('\n原文件名筛选与班级筛选');
  await setSearch('B卷');
  s = await snap();
  check('原文件名命中李四', s.names.length === 1 && s.names[0].indexOf('李四') >= 0, JSON.stringify(s.names));
  await setSearch('1班');
  s = await snap();
  check('班级命中两份', s.names.length === 2, JSON.stringify(s.names));

  console.log('\n无结果与清空');
  await setSearch('不存在的人');
  s = await snap();
  check('无结果提示可见', s.names.length === 0 && s.empty.indexOf('没有匹配的答题卡') >= 0, s.empty);
  await setSearch('');
  s = await snap();
  check('清空后恢复两份', s.names.length === 2, JSON.stringify(s.names));
  check('清空后选中态保持', s.activeFileId === 'B' && s.activeName === '高三 1班 李四', JSON.stringify(s));

  console.log('\n识别题号按钮状态：导入后醒目，识别完成降级');
  const qidState = async () => cdp.eval(`(function(){
    const b = document.querySelector('#btnQidDetect');
    return {
      next: b.classList.contains('btn-next'),
      quiet: b.classList.contains('btn-quiet'),
      disabled: !!b.disabled,
      title: b.title
    };
  })()`);
  await cdp.eval(`(function(){
    markQidDetectDone(false);
    renderIntakeGallery();
    return true;
  })()`);
  let q = await qidState();
  check('导入后按钮为 P0 醒目态', q.next && !q.quiet, JSON.stringify(q));
  check('状态切换不改 disabled', q.disabled === false, JSON.stringify(q));
  check('醒目态提示下一步', q.title.indexOf('下一步') >= 0, q.title);

  await cdp.eval(`(function(){ markQidDetectDone(true); renderIntakeGallery(); return true; })()`);
  q = await qidState();
  check('识别完成后降为弱化态', !q.next && q.quiet, JSON.stringify(q));
  check('完成态仍可再次点击（不改 disabled）', q.disabled === false, JSON.stringify(q));

  await cdp.eval(`(function(){ markQidDetectDone(false); closeQidDetectModal(); renderIntakeGallery(); return true; })()`);
  q = await qidState();
  check('取消不会误降级', q.next && !q.quiet, JSON.stringify(q));

  console.log('\n关键按钮静态分级');
  const classes = await cdp.eval(`(function(){
    const cls = (id) => document.querySelector(id).className;
    return {
      run: cls('#btnRun'),
      apply: cls('#btnQidApply'),
      detectRun: cls('#btnQidDetectRun'),
      applyAll: cls('#btnAnnoApplyAll'),
      generate: cls('#btnAssistantGenerateAll')
    };
  })()`);
  check('开始阅卷 / 确认生成题目为 P0', classes.run.indexOf('btn-next') >= 0 && classes.apply.indexOf('btn-next') >= 0, JSON.stringify(classes));
  check('识别全部区域 / 套用全部 / 生成细则为 P1', ['detectRun', 'applyAll', 'generate'].every((k) => classes[k].indexOf('btn-step') >= 0), JSON.stringify(classes));

  cdp.ws.close();
  console.log('\n失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
