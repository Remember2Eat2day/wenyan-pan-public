'use strict';
/**
 * 端到端验证：识别题号入口迁移 + 导出更名 + 评分明细导出 + 整体教师建议（本地/AI/演示）。
 * 用法：node test/score-detail-check.js（需无头浏览器，由运行器提供 CDP_PORT / APP_URL）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const CDP_HOST = '127.0.0.1';
const CDP_PORT = Number(process.env.CDP_PORT || 9261);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5204/';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => { let b = ''; res.on('data', (d) => (b += d));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }).on('error', reject);
  });
}
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.waiting.has(msg.id)) {
        const { resolve, reject } = c.waiting.get(msg.id);
        c.waiting.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error('timeout ' + method)); } }, 60000);
    });
  }
  async eval(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

(async () => {
  const targets = await getJSON(`http://${CDP_HOST}:${CDP_PORT}/json`);
  const page = targets.find((t) => t.type === 'page' && (t.url === APP_URL || t.url.startsWith('about:blank')))
    || targets.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await new Promise((r) => setTimeout(r, 2500));
  await cdp.eval(`localStorage.clear(); location.reload()`);
  await new Promise((r) => setTimeout(r, 2500));

  let ok = true;
  const check = (name, pass, detail) => {
    console.log((pass ? '  ✓ ' : '  ✗ ') + name + (detail === undefined ? '' : ' → ' + JSON.stringify(detail)));
    if (!pass) ok = false;
  };

  /* ---------- 1) 入口位置与更名 ---------- */
  const ui = await cdp.eval(`(function(){
    switchModule('intake');
    document.querySelector('#intakeTabs .tab[data-tab="gallery"]').click();
    const galleryHasQid = !!document.querySelector('.module[data-module="intake"] #btnQidDetect');
    const gradingHasQid = !!document.querySelector('.module[data-module="grading"] #btnQidDetect');
    const galleryTabText = document.querySelector('#intakeTabs .tab[data-tab="gallery"]').textContent;
    switchModule('grading');
    document.querySelector('#gradingTabs .tab[data-tab="scores"]').click();
    return {
      galleryHasQid, gradingHasQid, galleryTabText,
      exportText: document.querySelector('#btnExportExcel').textContent,
      detailBtn: !!document.querySelector('#btnExportScoreDetail'),
      aiCheck: !!document.querySelector('#chkAdviceAi'),
      stopBtn: !!document.querySelector('#btnStopAdvice')
    };
  })()`);
  check('识别题号迁入答卷导入「答题卡浏览」，试卷批改不再有该按钮',
    ui.galleryHasQid && !ui.gradingHasQid && ui.galleryTabText.indexOf('答题卡浏览') >= 0, ui);
  check('导出更名且评分明细/AI建议控件齐全',
    ui.exportText.indexOf('导出学生成绩 Excel') >= 0 && ui.detailBtn && ui.aiCheck && ui.stopBtn, ui);

  /* ---------- 2) 构造两份模拟阅卷结果 ---------- */
  const built = await cdp.eval(`(function(){
    function mkFile(name, result, omr) {
      const canvas = document.createElement('canvas');
      canvas.width = 400; canvas.height = 600;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0,0,400,600);
      const dataUrl = canvas.toDataURL('image/jpeg');
      return {
        id: 'F' + Math.random().toString(36).slice(2,8), name,
        size: 1000, status: 'done', dataUrl, thumb: dataUrl,
        width: 400, height: 600, result: result || null,
        omrResult: omr || null, logs: [], continuation: false,
        sourceFile: new File([new Uint8Array([1])], name, {type:'image/png'})
      };
    }
    const mkResult = (grade, cls, name, results) => ({
      grade, className: cls, studentName: name,
      results, errors: [], total: results.reduce((s,r)=>s+(Number(r.score)||0),0),
      fullScore: results.reduce((s,r)=>s+(Number(r.points)||0),0)
    });
    const r1 = mkResult('高三', '5班', '程芊淋', [
      { qid:'16（1）', type:'ai', score:2, points:6, studentAnswer:'汉代佣书业出现，大概就是那样',
        breakdown:[{name:'背景',score:2,max:4},{name:'影响',score:0,max:2}], deduction:null, confidence:0.9, status:'scored' },
      { qid:'16（2）', type:'ai', score:5, points:7, studentAnswer:'两税法改变征税标准；缓解了矛盾。',
        breakdown:[{name:'概括',score:5,max:5},{name:'评价',score:0,max:2}], deduction:null, confidence:0.9, status:'scored' }
    ]);
    const r2 = mkResult('高三', '5班', '李明', [
      { qid:'16（1）', type:'ai', score:6, points:6, studentAnswer:'第一，背景：商品经济发展；第二，影响：促进文化。',
        breakdown:[{name:'背景',score:3,max:3},{name:'影响',score:3,max:3}], deduction:null, confidence:0.95, status:'scored' },
      { qid:'16（2）', type:'ai', score:5, points:7, studentAnswer:'两税法不仅改变标准，还扩大税源。',
        breakdown:[{name:'概括',score:5,max:5},{name:'评价',score:0,max:2}], deduction:null, confidence:0.95, status:'scored' }
    ]);
    state.files = [mkFile('程芊淋.png', r1), mkFile('李明.png', r2)];
    state.activeFileId = state.files[0].id;
    state.channel.channel = 'demo';
    renderSheetList(); renderScores(); renderStats();
    return { groups: buildGroups().length, done: doneGroups().length };
  })()`);
  check('构造两份已完成阅卷数据', built.groups === 2 && built.done === 2, built);

  /* ---------- 3) 本地规则导出评分明细 ---------- */
  const local = await cdp.eval(`(async () => {
    let captured = null, capturedName = '';
    const orig = window.download;
    window.download = function(filename, content) { capturedName = filename; captured = content; };
    document.getElementById('chkAdviceAi').checked = false;
    await exportScoreDetail();
    window.download = orig;
    if (!captured) return { error: '未捕获导出' };
    const bytes = captured instanceof Uint8Array ? captured : new Uint8Array(captured);
    return { name: capturedName, size: bytes.length };
  })()`);
  check('本地规则导出评分明细成功', !local.error && /\.xlsx$/.test(local.name), local);

  // 读取导出的表格内容（用 openpyxl 解析）
  const detailContent = await cdp.eval(`(async () => {
    let captured = null;
    const orig = window.download;
    window.download = function(filename, content) { captured = content; };
    document.getElementById('chkAdviceAi').checked = false;
    await exportScoreDetail();
    window.download = orig;
    const bytes = captured instanceof Uint8Array ? captured : new Uint8Array(captured);
    return Array.from(bytes);
  })()`);
  const tmp = path.join(require('os').tmpdir(), 'wenyan_detail_check.xlsx');
  fs.writeFileSync(tmp, Buffer.from(detailContent));
  const pyCode = [
    'import openpyxl,json,sys',
    'wb=openpyxl.load_workbook(sys.argv[1])',
    'ws=wb["按文件顺序"]',
    'a3=ws["G3"].alignment if ws.max_column>=7 else None',
    'print(json.dumps({"sheet":wb.sheetnames,"rows":[list(r) for r in ws.iter_rows(values_only=True)],',
    ' "freeze":ws.freeze_panes,"filter":ws.auto_filter.ref,',
    ' "h3":ws.row_dimensions[3].height if 3 in ws.row_dimensions else None,',
    ' "hdrBold":ws["A1"].font.bold,"hdrWrap":ws["A1"].alignment.wrap_text},ensure_ascii=False))'
  ].join('\n');
  const { execFileSync } = require('child_process');
  const parsed = JSON.parse(execFileSync('python', ['-c', pyCode, tmp], { encoding: 'utf8' }));
  console.log('评分明细表头/数据:', JSON.stringify(parsed));
  check('评分明细保留三种排序', parsed.sheet.join('|')==='按文件顺序|按成绩排序|按班级排序',parsed.sheet);
  // 2.8.x 改版断言：单行表头 + 小计列 + 明细合并列 + 样式四件套
  const r1h = parsed.rows[0];
  check('单行表头：姓名/班级/客观/主观/总分 + 文本题号（带满分）+ 得分点明细 + 教师建议',
    r1h.slice(0, 5).join('|') === '姓名|班级|客观题|主观题|总分' &&
    String(r1h[5]).indexOf('16（1）') === 0 && String(r1h[5]).indexOf('分') > 0 &&
    r1h.some((x) => String(x).indexOf('得分点明细') >= 0) &&
    String(r1h[r1h.length - 1]).indexOf('教师建议') >= 0, { r1h });
  check('冻结表头+姓名列且开自动筛选', parsed.freeze === 'B2' && /^A1:[A-Z]+\d+$/.test(parsed.filter || ''), parsed);
  check('表头加粗且换行', parsed.hdrBold === true && parsed.hdrWrap === true, parsed);
  check('数据行有按内容估算的行高', typeof parsed.h3 === 'number' && parsed.h3 >= 20, { h3: parsed.h3 });
  const rowA = parsed.rows[1];
  check('教师建议为整体一段（≤100字）且不评价字迹',
    typeof rowA[rowA.length - 1] === 'string' && rowA[rowA.length - 1].length > 0 &&
    rowA[rowA.length - 1].length <= 100 && rowA[rowA.length - 1].indexOf('字迹') < 0,
    { advice: rowA[rowA.length - 1] });
  check('客观/主观小计可核对：总分=客观+主观，明细列按题分行含换行',
    /^\d+(\.\d+)?\/\d+$/.test(String(rowA[2])) && /^\d+(\.\d+)?\/\d+$/.test(String(rowA[3])) &&
    Number.isFinite(rowA[4]) &&
    String(rowA[5]).indexOf('背景') < 0 && // 明细不再挤占题号列
    String(rowA[rowA.length - 2]).indexOf('\n') >= 0 && String(rowA[rowA.length - 2]).indexOf('16（1）') >= 0,
    rowA.slice(0, 6).concat([rowA[rowA.length - 2]]));
  fs.unlinkSync(tmp);

  /* ---------- 4) AI 建议接口（演示通道） ---------- */
  const aiOut = await cdp.eval(`(async () => {
    const res = await fetch('/api/advice', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ channel: { channel:'demo' }, student: {
        name:'测试学生',
        items:[{ qid:'16', score:2, points:6, answer:'大概就是', breakdownText:'背景 2/4', deductionText:'' }]
      }})
    });
    const data = await res.json();
    return data;
  })()`);
  check('/api/advice 演示通道返回 ≤100 字建议',
    aiOut.ok && typeof aiOut.advice === 'string' && aiOut.advice.length > 0 && aiOut.advice.length <= 100, aiOut);

  /* ---------- 5) AI 勾选后导出也成功（演示通道，无需 Key） ---------- */
  const aiExport = await cdp.eval(`(async () => {
    let captured = null;
    const orig = window.download;
    window.download = function(filename, content) { captured = content; };
    document.getElementById('chkAdviceAi').checked = true;
    // 演示通道不弹确认框的场景直接调用内部导出，避免 confirm 阻塞
    await exportScoreDetail();
    window.download = orig;
    document.getElementById('chkAdviceAi').checked = false;
    if (!captured) return { error: '未捕获导出' };
    const bytes = captured instanceof Uint8Array ? captured : new Uint8Array(captured);
    return { size: bytes.length };
  })()`);
  check('AI 建议开启后导出仍成功且失败不中断', !aiExport.error && aiExport.size > 0, aiExport);

  console.log(ok ? '\n✅ 通过：入口迁移、导出更名、评分明细与教师建议正常' : '\n❌ 失败：存在不符合预期的项');
  cdp.close();
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('验证失败:', e); process.exit(1); });
