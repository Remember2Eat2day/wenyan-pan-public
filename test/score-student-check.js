'use strict';

/**
 * 评分区自愈式独立选中态的真实浏览器验证（可选）。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5204
 *   msedge --headless=new --remote-debugging-port=9341 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-score-student-profile http://127.0.0.1:5204/
 *   CDP_PORT=9341 APP_URL=http://127.0.0.1:5204/ node test/score-student-check.js
 *
 * 覆盖：评阅情况切卡不联动评分区 / 评分区切学生不改全局态 /
 *       删除当前学生自愈回退 / 清空空态 / 阅卷完成保留当前选择 / 搜索过滤 / 刷新默认第一份。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9341);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5204/';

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

  // 进入试卷批改 → 评分结果，并注入三份已阅卷答卷（身份来自识别结果）
  const setup = `(function(){
    document.querySelector('.module-tab[data-module="grading"]').click();
    document.querySelector('#gradingTabs .tab[data-tab="scores"]').click();
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    const mk = (id, name, grade, cls, who, score) => ({
      id, name: name + '.png', dataUrl: png, thumb: png, status: 'done', logs: [],
      columnCount: 1, columnConfidence: 0, columnImages: [],
      result: {
        grade, className: cls, studentName: who,
        results: [{ qid: '1', type: 'short', studentAnswer: '答', standard: '答',
          score, points: 10, status: 'correct', confidence: 0.9 }]
      }
    });
    state.corrections = {};
    state.files = [
      mk('A', 'A', '高三', '1班', '张三', 8),
      mk('B', 'B', '高三', '1班', '李四', 6),
      mk('C', 'C', '高三', '2班', '王五', 4)
    ];
    state.activeFileId = 'A';
    state.scoreStudentId = null;
    renderScores();
    return true;
  })()`;
  await cdp.eval(setup);

  const snap = () => cdp.eval(`(function(){
    const activeItem = document.querySelector('#scoreStudentList .score-student-item.active');
    const card = Array.from(document.querySelectorAll('#scoreCards .score-card'))
      .find((x) => x.querySelector('.k') && x.querySelector('.k').textContent === '总分');
    const sheetActive = document.querySelector('#sheetList .sheet-item.active .sheet-name');
    return {
      scoreId: state.scoreStudentId,
      activeFileId: state.activeFileId,
      listCount: document.querySelectorAll('#scoreStudentList .score-student-item').length,
      listNames: Array.from(document.querySelectorAll('#scoreStudentList .score-student-name')).map((x) => x.textContent),
      activeName: activeItem ? activeItem.querySelector('.score-student-name').textContent : null,
      total: card ? card.querySelector('.v').textContent.trim() : null,
      selectValue: document.querySelector('#scoreSheetSelect').value,
      sheetActive: sheetActive ? sheetActive.textContent : null
    };
  })()`);

  console.log('初始状态：默认第一份，下拉与列表同步');
  let s = await snap();
  check('列表显示三名学生身份', s.listCount === 3
    && s.listNames.join('|') === '高三 1班 张三|高三 1班 李四|高三 2班 王五', JSON.stringify(s.listNames));
  check('默认选中第一份', s.scoreId === 'A' && s.activeName === '高三 1班 张三' && s.total.indexOf('8') === 0, JSON.stringify(s));
  check('下拉同步第一份', s.selectValue === 'A', 'select=' + s.selectValue);

  console.log('\n评分区切学生：不影响全局选中态与评阅情况');
  await cdp.eval(`(function(){
    Array.from(document.querySelectorAll('#scoreStudentList .score-student-item'))
      .find((x) => x.querySelector('.score-student-name').textContent.indexOf('李四') >= 0).click();
    return true;
  })()`);
  s = await snap();
  check('评分区切到李四', s.scoreId === 'B' && s.activeName === '高三 1班 李四' && s.total.indexOf('6') === 0, JSON.stringify(s));
  check('activeFileId 保持 A', s.activeFileId === 'A', 'activeFileId=' + s.activeFileId);

  console.log('\n评阅情况切卡：评分结果不跟随');
  await cdp.eval('setActiveFile("C")');
  s = await snap();
  check('全局选中态切到 C', s.activeFileId === 'C' && s.sheetActive.indexOf('王五') >= 0, JSON.stringify(s));
  check('评分结果仍是李四', s.scoreId === 'B' && s.activeName === '高三 1班 李四' && s.total.indexOf('6') === 0, JSON.stringify(s));

  console.log('\n删除当前学生：自愈回退到第一份且不动全局选中态');
  await cdp.eval('deleteSelectedFile("B", true)');
  s = await snap();
  check('列表剩两人', s.listCount === 2, 'count=' + s.listCount);
  check('自愈回退到张三', s.scoreId === 'A' && s.activeName === '高三 1班 张三', JSON.stringify(s));
  check('删除未改写 activeFileId', s.activeFileId === 'C', 'activeFileId=' + s.activeFileId);

  console.log('\n阅卷完成（新增结果）：保持当前选择');
  await cdp.eval('setScoreStudent("C")');
  const beforeDone = await snap();
  await cdp.eval(`(function(){
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    state.files.push({ id: 'D', name: 'D.png', dataUrl: png, thumb: png, status: 'done', logs: [],
      columnCount: 1, columnConfidence: 0, columnImages: [],
      result: { grade: '高三', className: '3班', studentName: '赵六',
        results: [{ qid: '1', type: 'short', studentAnswer: '答', standard: '答', score: 2,
          points: 10, status: 'correct', confidence: 0.8 }] } });
    renderScores();
    return true;
  })()`);
  s = await snap();
  check('新增结果后列表变为三人', s.listCount === 3, 'count=' + s.listCount);
  check('当前选择保持王五', s.scoreId === beforeDone.scoreId && s.activeName === '高三 2班 王五', JSON.stringify(s));

  console.log('\n搜索过滤：只筛选列表，不改变选中结果');
  await cdp.eval(`(function(){
    const inp = document.querySelector('#scoreStudentSearch');
    inp.value = '赵六';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(350); // 搜索框 200ms 防抖，等重绘完再取值
  s = await snap();
  check('过滤后只剩赵六', s.listCount === 1 && s.listNames[0] === '高三 3班 赵六', JSON.stringify(s.listNames));
  // 过滤只隐藏不匹配项，选中项即使不在可见列表中，右侧结果也不受影响
  check('选中结果未变', s.scoreId === 'C' && s.total.indexOf('4') === 0 && s.selectValue === 'C', JSON.stringify(s));
  await cdp.eval(`(function(){
    const inp = document.querySelector('#scoreStudentSearch');
    inp.value = '';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);

  console.log('\n清空原图：评分区进入空态并自愈清空选中 id');
  await cdp.eval(`(function(){
    state.files = []; state.activeFileId = null; state.scoreStudentId = 'D';
    renderScores();
    return true;
  })()`);
  s = await snap();
  const emptyText = await cdp.eval(`document.querySelector('#scoreStudentList').textContent`);
  check('评分区选中态自愈为空', s.scoreId === null && s.listCount === 0, JSON.stringify(s));
  check('显示空态提示', emptyText.indexOf('尚无阅卷结果') >= 0, emptyText);

  console.log('\n刷新：评分区默认回到第一份，不依赖持久化的学生选择');
  await cdp.eval('location.reload()');
  await sleep(2200);
  const fresh = await cdp.eval(`({
    scoreId: state.scoreStudentId,
    listCount: document.querySelectorAll('#scoreStudentList .score-student-item').length
  })`);
  check('刷新后选中态为空、列表为空态', fresh.scoreId === null && fresh.listCount === 0, JSON.stringify(fresh));

  cdp.ws.close();
  console.log('\n失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
