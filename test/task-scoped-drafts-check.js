'use strict';
/**
 * 任务私有数据作用域专项（1.1.4）：
 *  - 一次性会话关窗无条件清空题目区 + 待应用草稿区（无成绩静默清、有成绩确认后清）
 *  - 归档任务草稿随任务存取，切任务不串味；长期记忆仍全局
 * 运行：RUN_TEST=task-scoped-drafts-check.js RUN_PORT=5455 RUN_CDP=9455 node test/.tmp-runner.js
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9455);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5455/';
function getJSON(url) {
  return new Promise((resolve, reject) => {
    require('http').get(url, (res) => { let t = ''; res.on('data', c => t += c); res.on('end', () => resolve(JSON.parse(t))); }).on('error', reject);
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
      if (msg.id && c.pending.has(msg.id)) {
        const { resolve, reject } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    };
    return c;
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}
let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + '\n      ' + JSON.stringify(detail)); }
}

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find(x => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find(x => x.type === 'page');
  const c = await Cdp.connect(page.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 40; i++) {
    if (await c.eval(`document.readyState==='complete' && typeof state!=='undefined'`)) break;
    await new Promise(r => setTimeout(r, 250));
  }
  await new Promise(r => setTimeout(r, 400));

  console.log('\n[一次性会话：关窗无条件清空]');
  const onetime = JSON.parse(await c.eval(`(function(){
    var realConfirm = window.confirm;
    var asks = 0;
    window.confirm = function(){ asks++; return true; };
    // 造一次性会话：有题目 + 有草稿，无成绩
    state.importSessionMode = 'onetime';
    state.sessionExported = false;
    state.grading.questions = [{id:'1',points:2,standard:'答案',rubric:{text:'细则'}}];
    state.grading.materials = {'1':'材料'};
    state.assistant.drafts = [{id:'d1',qid:'1',answer:'答案',rubric:'细则',applied:false}];
    var allowed = onExitRequested();
    var noScore = {
      allowed: allowed, asks: asks,
      questions: state.grading.questions.length,
      materials: Object.keys(state.grading.materials || {}).length,
      drafts: state.assistant.drafts.length,
      mode: state.importSessionMode
    };
    // 再造有未导出成绩的场景：确认后清空
    state.importSessionMode = 'onetime';
    state.grading.questions = [{id:'1',points:2}];
    state.assistant.drafts = [{id:'d2',qid:'1',answer:'A',applied:false}];
    state.files = [{id:'f1',name:'卡.png',status:'done',result:{total:5}}];
    allowed = onExitRequested();
    var withScore = {
      allowed: allowed, asks: asks,
      questions: state.grading.questions.length,
      drafts: state.assistant.drafts.length
    };
    window.confirm = realConfirm;
    state.files = [];
    return JSON.stringify({ noScore: noScore, withScore: withScore });
  })()`));
  check('无成绩关窗：静默清空题目区+草稿区并允许退出',
    onetime.noScore.allowed && onetime.noScore.asks === 0 && onetime.noScore.questions === 0
      && onetime.noScore.materials === 0 && onetime.noScore.drafts === 0, onetime);
  check('有未导出成绩关窗：弹确认后清空',
    onetime.withScore.allowed && onetime.withScore.asks === 1
      && onetime.withScore.questions === 0 && onetime.withScore.drafts === 0, onetime);

  console.log('\n[归档任务：草稿随任务存取]');
  const archival = JSON.parse(await c.eval(`(function(){
    state.importSessionMode = 'reusable';
    state.assistant.drafts = [{id:'d3',qid:'2',answer:'B',rubric:'细则2',applied:false}];
    var m = window.TaskArchive.buildManifest(state, { id:'task-A', examName:'甲' });
    var stored = (m.snapshot.assistantDrafts || []).map(function(d){ return d.id; });
    return JSON.stringify({ stored: stored, hasKey: Object.prototype.hasOwnProperty.call(m.snapshot,'assistantDrafts') });
  })()`));
  check('归档 manifest 写入任务私有草稿', archival.hasKey && archival.stored.indexOf('d3') >= 0, archival);

  const restore = JSON.parse(await c.eval(`(function(){
    // 模拟从任务 A 切到任务 B：localStorage 残留 A 的草稿，B 的归档草稿为空
    state.assistant.drafts = [{id:'stale-A',qid:'1',answer:'X',applied:false}];
    var manifestB = {
      id: 'task-B',
      files: [], originalIndex: [],
      snapshot: { grading:{questions:[]}, annotate:{}, templates:[], corrections:{}, assistantDrafts: [{id:'d4',qid:'3',answer:'C',applied:false}] }
    };
    applyArchivedSnapshot(manifestB);
    var b = state.assistant.drafts.map(function(d){ return d.id; });
    // 再切到归档无草稿的任务 C：应清空，不留 B 的
    var manifestC = { id:'task-C', files:[], originalIndex:[], snapshot:{ grading:{questions:[]}, annotate:{}, templates:[], corrections:{} } };
    applyArchivedSnapshot(manifestC);
    var cc = state.assistant.drafts.length;
    return JSON.stringify({ b: b, c: cc });
  })()`));
  check('恢复任务 B 用归档草稿覆盖 localStorage 残留', restore.b.length === 1 && restore.b[0] === 'd4', restore);
  check('恢复无草稿任务 C 时清空（不串味）', restore.c === 0, restore);

  const memory = JSON.parse(await c.eval(`(function(){
    // 长期记忆是全局的：applyArchivedSnapshot 不应动 memory
    state.assistant.memory.habits = '全局习惯';
    applyArchivedSnapshot({ id:'t', files:[], snapshot:{ grading:{questions:[]}, annotate:{}, templates:[], corrections:{} } });
    return JSON.stringify({ habits: state.assistant.memory.habits });
  })()`));
  check('长期记忆不受任务切换影响（仍全局）', memory.habits === '全局习惯', memory);

  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
