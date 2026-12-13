'use strict';

/**
 * 单份答题卡重新阅卷端到端验证（可选）。
 * 运行前需先启动服务与 CDP 浏览器：
 *   node server.js --port 5218
 *   msedge --headless=new --remote-debugging-port=9355 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-regrade-profile http://127.0.0.1:5218/
 *   CDP_PORT=9355 APP_URL=http://127.0.0.1:5218/ node test/regrade-check.js
 *
 * 覆盖：列表按钮位置与门禁 → 单份重阅只覆盖目标卷、他卷结果原样不动 →
 *       人工校正层不受影响 → 请求级失败恢复旧成绩 → 并发互斥。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9355);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5218/';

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
      const detail = d.exception && (d.exception.description || d.exception.value) || d.text;
      throw new Error(detail + (d.lineNumber !== undefined ? ` (line ${d.lineNumber})` : ''));
    }
    return r.result.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0; let fail = 0;
function chk(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}
async function waitIdle(cdp, tries = 60) {
  for (let i = 0; i < tries; i++) {
    if (await cdp.eval(`state.runStage === 'idle'`)) return true;
    await sleep(250);
  }
  return false;
}

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  if (!page) throw new Error('未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined' && typeof runGrading === 'function'`)) break;
    await sleep(250);
  }

  console.log('① 导入两份答题卡并整批阅卷（演示通道）');
  // 注意顺序：导入会按设计清空任务私有数据（含题目清单），必须先导入再配题
  await cdp.eval(`(async () => {
    const mk = async (label) => {
      const cv = document.createElement('canvas'); cv.width = 400; cv.height = 200;
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, 400, 200);
      cx.fillStyle = '#000'; cx.font = '28px sans-serif'; cx.fillText(label, 20, 100);
      const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
      return new File([blob], label + '.png', { type: 'image/png' });
    };
    await addFiles([await mk('sheet-A'), await mk('sheet-B')]);
  })()`);
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`state.files.length === 2 && state.files.every((f) => f.dataUrl)`)) break;
    await sleep(250);
  }
  chk(await cdp.eval(`state.files.length`) === 2, '两份答题卡导入成功');
  await cdp.eval(`state.channel.channel = 'demo';
    window.confirm = function(){ return true; };
    state.grading.questions = [{ id: '1', type: 'ai', points: 10, standard: '标准答案甲', rubric: { text: '' } }];`);
  await cdp.eval(`for(const g of buildAllGroups())state.annotate.byGroup[annoKeyOf(g)]={1:[{qid:'1',page:1,part:1,x:.05,y:.1,w:.85,h:.8}]};runGrading()`);
  chk(await waitIdle(cdp), '整批阅卷完成回到 idle');
  chk(await cdp.eval(`state.files.every((f) => f.status === 'done' && f.result)`) === true, '两份都已阅且有结果');

  const desk=await cdp.eval(`(async()=>{
    const g=buildAllGroups()[0], q=aiQuestions()[0], f=g.files[0];
    const api=window.WYDesk;
    api.desk();document.querySelector('dialog.wy-desk').close();
    api.details(g);document.querySelector('dialog.wy-desk').close();
    api.points();document.querySelector('dialog.wy-desk').close();
    const res=f.result;
    await api.regrade(g,q,true);
    const cached=res!==f.result && f.revisions.length===1;
    const sheets=WYReports.sheets();
    const bytes=Xlsx.build({sheets});
    const visible=[...document.querySelectorAll('button')].map(b=>b.textContent);
    return {cached,count:sheets.length,bytes:bytes.byteLength||bytes.size||bytes.length,
      buttons:['学生名册','复核与抽检','综合分析与导出','评分点'].every(label=>visible.includes(label))};
  })()`);
  chk(desk.cached&&desk.buttons&&desk.count===10&&desk.bytes>1000,'区域缓存重判、版本备份及综合导出 '+JSON.stringify(desk));
  const restored=await cdp.eval(`(async()=>{
    const click=async label=>{
      const b=Array.from(document.querySelectorAll('button')).find(b=>b.textContent===label&&b.isConnected);
      if(!b)throw Error('missing '+label);
      await b.onclick();
    };
    state.importSessionMode='reusable';
    await click('浏览器本地任务');await click('保存本任务并开启自动保存');
    const before=state.files[0].result.total;
    WYDesk.reset();
    state.files=[];
    await click('浏览器本地任务');
    const restore=Array.from(document.querySelectorAll('dialog[open] button')).find(b=>b.textContent==='恢复');
    if(!restore)return false;
    await restore.onclick();
    await Promise.all(state.files.map(f=>awaitPreviewData(f)));
    renderSheetList();
    const g=buildAllGroups()[0];
    const valid=state.files.length===2 && groupResult(g).total===before && regionsForGroup(g).length===1 && g.files[0].revisions.length===1;
    WYDesk.reset();return valid;
  })()`);
  chk(restored,'IndexedDB 调用归档恢复路径后保留标注、成绩、原图与版本');
  const trial=await cdp.eval(`(async()=>{
    const gs=buildAllGroups(),before=JSON.stringify(gs.map(groupResult));
    openCalibrationModal();
    const cal=state.calibration;
    cal.selected=gs.map(g=>g.id);
    cal.human=Object.fromEntries(gs.map(g=>[g.id,{'1':4}]));
    cal.step=2;renderCalibration();
    await runCalibrationAi();
    if(!cal.aiDone)return {failed:'initial'};
    cal.step=3;renderCalibration();
    const q=state.grading.questions[0],source=q.standard;
    const find=s=>Array.from(document.querySelectorAll('#calibrationBody button')).find(b=>b.textContent.includes(s));
    document.querySelector('#calibrationBody textarea').value='试判修订，按证据评分';
    await find('采用编辑框').onclick();
    await find('同一批样本').onclick();
    const ok=cal.aiDone&&cal.step===3&&cal.before?.['1']?.valid===2&&q.standard===source&&
      q.rubric.text==='试判修订，按证据评分'&&JSON.stringify(gs.map(groupResult))===before&&
      gs.every(g=>cal.human[g.id]['1']===4&&cal.ai[g.id]);
    closeCalibrationModal();
    return {ok};
  })()`);
  chk(trial.ok,'试判修订保留答案、原样本、教师分和正式成绩');
  console.log('② 列表按钮：组首页有「重新阅卷」，续页没有');
  const btnInfo = await cdp.eval(`JSON.stringify({
    count: document.querySelectorAll('.sheet-regrade').length,
    inTools: Array.from(document.querySelectorAll('.sheet-regrade')).every((b) => b.parentElement.classList.contains('sheet-tools')),
    disabled: Array.from(document.querySelectorAll('.sheet-regrade')).some((b) => b.disabled)
  })`);
  const bi = JSON.parse(btnInfo);
  chk(bi.count === 2, '两份答题卡各一个重新阅卷按钮（实际 ' + bi.count + '）');
  chk(bi.inTools === true, '按钮位于 sheet-tools 工具行（与并入上一张同位置）');
  chk(bi.disabled === false, '空闲态按钮可点');

  console.log('③ 单份重阅：只覆盖目标卷，他卷原样不动');
  // 篡改两份结果：A→999（目标，应被覆盖回演示值）、B→888（他卷，应保持不变）
  await cdp.eval(`state.files[0].result.results[0].score = 999; state.files[1].result.results[0].score = 888; renderScores();`);
  // 点击与门禁断言放在同一次同步求值里：演示通道极快，跨 eval 时阅卷可能已结束
  const gate = await cdp.eval(`(function(){
    document.querySelectorAll('.sheet-regrade')[0].click();
    return JSON.stringify({
      stage: state.runStage,
      btnDisabled: document.querySelectorAll('.sheet-regrade')[0].disabled,
      mainBtn: document.querySelector('#btnRun').textContent
    });
  })()`);
  const gt = JSON.parse(gate);
  chk(gt.stage !== 'idle', '点击后进入阅卷态');
  chk(gt.btnDisabled === true, '阅卷进行中按钮禁用（防重复点击）');
  chk(/暂停|停止/.test(gt.mainBtn), '主按钮切到中断入口（当前文案「' + gt.mainBtn + '」）');
  chk(await waitIdle(cdp), '单份重阅完成回到 idle');
  const after = await cdp.eval(`JSON.stringify({
    a: state.files[0].result.results[0].score,
    aStatus: state.files[0].status,
    b: state.files[1].result.results[0].score,
    bStatus: state.files[1].status,
    notice: (document.querySelector('#runNotice') || {}).textContent || ''
  })`);
  const af = JSON.parse(after);
  chk(af.a !== 999, '目标卷 A 的篡改分已被新结果覆盖（现 ' + af.a + '）');
  chk(af.aStatus === 'done', '目标卷状态 done');
  chk(af.b === 888, '他卷 B 结果原样不动（仍 888）');
  chk(af.bStatus === 'done', '他卷 B 状态未被重置');
  chk(String(af.notice).indexOf('重新阅卷结束') >= 0, '完成提示为单份文案：' + JSON.stringify(String(af.notice).slice(0, 40)));

  console.log('④ 失败语义：请求级失败恢复旧成绩；服务端判分失败也保留旧成绩');
  // ④a 请求级失败（fetch 直接 reject）：旧成绩必须恢复，不丢分
  await cdp.eval(`state.files[1].result.results[0].score = 777; state.files[1].status = 'done';
    window.__realFetch = window.fetch;
    window.fetch = () => Promise.reject(new Error('mock network down'));`);
  await cdp.eval(`document.querySelectorAll('.sheet-regrade')[1].click()`);
  chk(await waitIdle(cdp, 80), '请求级失败路径回到 idle');
  await cdp.eval(`window.fetch = window.__realFetch;`);
  const fb = await cdp.eval(`JSON.stringify({
    b: state.files[1].result ? state.files[1].result.results[0].score : null,
    bStatus: state.files[1].status,
    a: state.files[0].result.results[0].score
  })`);
  const f = JSON.parse(fb);
  chk(f.b === 777, '请求级失败后 B 恢复旧成绩（777，不丢分）');
  chk(f.bStatus === 'done', '请求级失败后 B 状态恢复 done');
  chk(f.a !== undefined && f.a !== 777, '他卷 A 不受失败路径影响');
  // ④b 服务端判分失败（custom 通道不可达）：原分保留，失败另记
  // runGrading 先 readChannelForm()，只改 state 会被「缺项」拦在发请求之前 → 必须填表单
  await cdp.eval(`(function(){
    document.querySelector('.seg-btn[data-channel="custom"]').click();
    var set = function (id, v) { var x = document.querySelector('#' + id); if (x) x.value = v; };
    set('cfgBaseUrl', 'http://127.0.0.1:9/v1'); set('cfgApiKey', 'x'); set('cfgModel', 'x');
    set('cfgRetries', '0'); set('cfgTimeout', '5000');
    return state.channel.channel;
  })()`);
  await cdp.eval(`document.querySelectorAll('.sheet-regrade')[1].click()`);
  chk(await waitIdle(cdp, 80), '服务端失败路径回到 idle');
  const eb = await cdp.eval(`JSON.stringify({
    bStatus: state.files[1].status,
    bResultStatus: state.files[1].result ? state.files[1].result.status : null,
    bTotal: state.files[1].result?.results[0]?.score, failed:!!state.files[1].lastFailure
  })`);
  const eb2 = JSON.parse(eb);
  chk(eb2.bStatus==='done' && eb2.bResultStatus==='done' && eb2.failed,'旧状态保留，记录重判失败');
  chk(eb2.bTotal===777,'重判失败不得清空已确认的成绩');

  console.log('⑤ 并发互斥：阅卷中再点单份/整批均被挡');
  await cdp.eval(`state.channel.channel = 'demo';
    window.__realFetch = window.fetch;
    window.fetch = function(url, opts) {
      if (String(url).indexOf('/api/analyze') < 0) return window.__realFetch.apply(this, arguments);
      return new Promise(function(resolve) {
        setTimeout(function() { window.__realFetch(url, opts).then(resolve); }, 500);
      });
    };`);
  await cdp.eval(`document.querySelectorAll('.sheet-regrade')[0].click()`);
  const blocked = await cdp.eval(`(function(){
    const before = state.runStage;
    runGrading();            // 整批入口：runStage 门禁应直接 return
    const btn = document.querySelectorAll('.sheet-regrade')[1];
    btn.click();             // 另一份单份：按钮 disabled + 门禁双保险
    return JSON.stringify({ before, after: state.runStage, stillSingle: state.runSingle === true });
  })()`);
  const bl = JSON.parse(blocked);
  chk(bl.stillSingle === true, '阅卷中重复触发不会变成整批或第二份并发');
  await waitIdle(cdp);

  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
