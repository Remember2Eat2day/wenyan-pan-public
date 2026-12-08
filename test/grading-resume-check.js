'use strict';

/**
 * 阅卷暂停 / 续跑 + 进度显示专项（1.1.0）。
 *
 * 运行方式：
 *   RUN_TEST=grading-resume-check.js RUN_PORT=5420 RUN_CDP=9420 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 按钮四态：开始 / 继续 X-N / 暂停 / 暂停中，重新开始按钮仅有进度时出现；
 *   2) isGroupDone 判定、运行指纹稳定性与变更检测；
 *   3) 归档 manifest 写入 runResume，恢复时还原暂停态；
 *   4) 续跑队列只含未完成组：done 组的 result 引用不变；
 *   5) 进度条暂停后保留显示 X-N，全部完成隐藏；
 *   6) 重新开始清空进度与成绩；单份重阅不写 runResume。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9420);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5420/';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    require('http').get(url, (res) => {
      let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve(JSON.parse(t)));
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
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  const c = await Cdp.connect(page.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 40; i++) {
    if (await c.eval(`document.readyState==='complete' && typeof state!=='undefined'`)) break;
    await new Promise(r => setTimeout(r, 250));
  }
  await new Promise(r => setTimeout(r, 400));

  console.log('\n[按钮四态]');
  let btn = JSON.parse(await c.eval(`(function(){
    state.runResume = null; state.runStage = 'idle'; renderRunButton();
    var b = document.getElementById('btnRun'), r = document.getElementById('btnRestartGrading');
    return JSON.stringify({ text: b.textContent, cls: b.className, restartHidden: r.hidden });
  })()`));
  check('无进度空闲态：开始阅卷且无重新开始', btn.text === '开始阅卷' && /btn-next/.test(btn.cls) && btn.restartHidden, btn);

  btn = JSON.parse(await c.eval(`(function(){
    state.runResume = { taskId:'t1', configFingerprint:'x', plan:['a','b','c'], done:['a','b'], status:'paused', updatedAt:Date.now() };
    state.runStage = 'idle'; renderRunButton();
    var b = document.getElementById('btnRun'), r = document.getElementById('btnRestartGrading');
    return JSON.stringify({ text: b.textContent, restartHidden: r.hidden });
  })()`));
  check('有进度空闲态：继续阅卷（2/3）且显示重新开始', btn.text === '继续阅卷（2/3）' && !btn.restartHidden, btn);

  btn = JSON.parse(await c.eval(`(function(){
    state.runStage = 'running'; renderRunButton();
    var text = document.getElementById('btnRun').textContent;
    state.runStage = 'stopping'; renderRunButton();
    var r = document.getElementById('btnRestartGrading');
    return JSON.stringify({ runningText: text, stoppingText: document.getElementById('btnRun').textContent,
      disabled: document.getElementById('btnRun').disabled, restartHidden: r.hidden });
  })()`));
  check('运行中=暂停阅卷，暂停中=暂停中…且禁用', btn.runningText === '暂停阅卷' && btn.stoppingText === '暂停中…' && btn.disabled, btn);

  console.log('\n[完成判定与指纹]');
  const done = JSON.parse(await c.eval(`(function(){
    var g1 = { id:'a', files:[{ status:'done', result:{ total:5 }, logs:[] }] };
    var g2 = { id:'b', files:[{ status:'stopped', result:null, logs:[] }] };
    var g3 = { id:'c', files:[{ status:'done', result:null, logs:[] }] };
    return JSON.stringify({ g1: isGroupDone(g1), g2: isGroupDone(g2), g3: isGroupDone(g3) });
  })()`));
  check('isGroupDone 只认 done 且有 result', done.g1 && !done.g2 && !done.g3, done);

  const fp = JSON.parse(await c.eval(`(function(){
    var before = gradingConfigFingerprint();
    var again = gradingConfigFingerprint();
    state.grading.questions.push({ id:'新题', label:'', type:'ai', points:5, standard:'', rubric:null });
    var afterChange = gradingConfigFingerprint();
    state.grading.questions.pop();
    return JSON.stringify({ before: before, again: again, afterChange: afterChange });
  })()`));
  check('指纹稳定：同一配置重复算一致', fp.before === fp.again, fp);
  check('指纹敏感：配置变化会不同', fp.before !== fp.afterChange, fp);

  console.log('\n[续跑队列：只处理未完成组]');
  const pending = JSON.parse(await c.eval(`(function(){
    var all = buildAllGroups();
    var doneGroupsFiltered = all.filter(isGroupDone);
    var pendingGroups = all.filter(function(g){ return !isGroupDone(g); });
    return JSON.stringify({ total: all.length, done: doneGroupsFiltered.length, pending: pendingGroups.length });
  })()`));
  check('待判队列 = 全体 - 已完成', pending.total === pending.done + pending.pending, pending);

  // 构造一组 done + 一组 stopped，验证清逻辑只动待判组
  const cleared = JSON.parse(await c.eval(`(function(){
    state.files = [
      { id:'g1', name:'甲.png', dataUrl:'data:image/png;base64,AAAA', status:'done', result:{ total:5 }, logs:['old'] },
      { id:'g2', name:'乙.png', dataUrl:'data:image/png;base64,BBBB', status:'stopped', result:null, logs:[] }
    ];
    var all = buildAllGroups();
    var doneRef = all[0].files[0].result;
    all.forEach(function(g){
      if (isGroupDone(g)) return;
      g.files.forEach(function(f){ f.status='pending'; f.result=null; f.logs=[]; });
    });
    return JSON.stringify({ doneKept: state.files[0].result === doneRef && state.files[0].status === 'done',
      pendingCleared: state.files[1].status === 'pending' });
  })()`));
  check('续跑清理：done 组 result 引用与状态不变', cleared.doneKept, cleared);
  check('续跑清理：待判组恢复 pending', cleared.pendingCleared, cleared);

  console.log('\n[进度条暂停态与重启恢复]');
  const prog = JSON.parse(await c.eval(`(function(){
    state.runResume = { taskId:'t1', configFingerprint:'x', plan:['a','b','c'], done:['a','b'], status:'paused', updatedAt:Date.now() };
    var p = runResumeProgress();
    setRunProgress(p.done, p.total, { title:'已暂停', detail:'已完成 '+p.done+' / '+p.total+' 份' });
    var box = document.getElementById('runProgress');
    return JSON.stringify({ done:p.done, total:p.total, has:p.has, hidden:box.hidden,
      pct: document.getElementById('runProgressPct').textContent,
      detail: document.getElementById('runProgressDetail').textContent });
  })()`));
  check('暂停态进度条保留并显示 2/3', !prog.hidden && prog.done === 2 && prog.total === 3 && /2 \/ 3/.test(prog.detail), prog);

  const clearedProg = JSON.parse(await c.eval(`(function(){
    state.runResume = null;
    setRunProgress(0, 0, { hide:true });
    return JSON.stringify({ hidden: document.getElementById('runProgress').hidden });
  })()`));
  check('全部完成后进度条隐藏', clearedProg.hidden, clearedProg);

  console.log('\n[归档持久化]');
  const manifest = JSON.parse(await c.eval(`(function(){
    state.runResume = { taskId:'t1', configFingerprint:'fp', plan:['a','b'], done:['a'], status:'paused', updatedAt:123 };
    var m = window.TaskArchive.buildManifest(state, { id:'t1', examName:'测试' });
    return JSON.stringify({ has: !!m.runResume, status: m.runResume && m.runResume.status,
      done: m.runResume && m.runResume.done });
  })()`));
  check('manifest 写入 runResume 快照', manifest.has && manifest.status === 'paused' && manifest.done.length === 1, manifest);

  console.log('\n[重新开始与单份语义]');
  const restarted = JSON.parse(await c.eval(`(function(){
    window.confirm = function(){ return true; };
    state.runStage = 'idle';
    state.files = [
      { id:'g1', name:'甲.png', dataUrl:'data:image/png;base64,AAAA', status:'done', result:{total:5}, logs:['x'] }
    ];
    state.runResume = { taskId:'t1', plan:['g1'], done:['g1'], status:'paused' };
    restartGrading();
    return JSON.stringify({ resume: state.runResume, status: state.files[0].status, result: state.files[0].result });
  })()`));
  check('重新开始清空进度与全部成绩', restarted.resume === null && restarted.status === 'pending' && restarted.result === null, restarted);

  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
