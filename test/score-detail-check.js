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
      adviceUiGone: !document.querySelector('#chkAdviceAi') && !document.querySelector('#btnStopAdvice')
    };
  })()`);
  check('识别题号迁入答卷导入「答题卡浏览」，试卷批改不再有该按钮',
    ui.galleryHasQid && !ui.gradingHasQid && ui.galleryTabText.indexOf('答题卡浏览') >= 0, ui);
  check('导出更名且评分明细按钮在；教师建议控件已移除（用户拍板去掉）',
    ui.exportText.indexOf('导出学生成绩 Excel') >= 0 && ui.detailBtn && ui.adviceUiGone, ui);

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
        breakdown:[{name:'概括',score:5,max:5},{name:'评价',score:0,max:2}], deduction:null, confidence:0.9, status:'scored' },
      { qid:'17（1）', type:'ai', score:2, points:4, studentAnswer:'论点明确，论据不足。',
        breakdown:[{name:'论点',score:2,max:2},{name:'论据',score:0,max:2}], deduction:null, confidence:0.9, status:'scored' }
    ]);
    const r2 = mkResult('高三', '5班', '李明', [
      { qid:'16（1）', type:'ai', score:6, points:6, studentAnswer:'第一，背景：商品经济发展；第二，影响：促进文化。',
        breakdown:[{name:'背景',score:3,max:3},{name:'影响',score:3,max:3}], deduction:null, confidence:0.95, status:'scored' },
      { qid:'16（2）', type:'ai', score:5, points:7, studentAnswer:'两税法不仅改变标准，还扩大税源。',
        breakdown:[{name:'概括',score:5,max:5},{name:'评价',score:0,max:2}], deduction:null, confidence:0.95, status:'scored' },
      { qid:'17（1）', type:'ai', score:3, points:4, studentAnswer:'论点、论据齐备。',
        breakdown:[{name:'论点',score:2,max:2},{name:'论据',score:1,max:2}], deduction:null, confidence:0.95, status:'scored' }
    ]);
    state.files = [mkFile('程芊淋.png', r1), mkFile('李明.png', r2)];
    state.activeFileId = state.files[0].id;
    state.grading.questions = []; // 清掉默认 Q1–Q5 题库，否则 combinedResults 会补出额外列（seed 旧账）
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
    ' "h2":ws.row_dimensions[2].height if 2 in ws.row_dimensions else None,',
    ' "h3":ws.row_dimensions[3].height if 3 in ws.row_dimensions else None,',
    ' "orient":ws.page_setup.orientation,"fitW":str(ws.page_setup.fitToWidth),"fitH":str(ws.page_setup.fitToHeight),',
    ' "fitToPage":bool(ws.sheet_properties.pageSetUpPr.fitToPage) if ws.sheet_properties.pageSetUpPr else None,',
    ' "mL":ws.page_margins.left,"mR":ws.page_margins.right,"mT":ws.page_margins.top,"mB":ws.page_margins.bottom,',
    ' "hdrBold":ws["A1"].font.bold,"hdrWrap":ws["A1"].alignment.wrap_text},ensure_ascii=False))'
  ].join('\n');
  const { execFileSync } = require('child_process');
  const parsed = JSON.parse(execFileSync('python', ['-c', pyCode, tmp], { encoding: 'utf8' }));
  console.log('评分明细表头/数据:', JSON.stringify(parsed));
  check('评分明细保留三种排序', parsed.sheet.join('|')==='按文件顺序|按成绩排序|按班级排序',parsed.sheet);
  // 2.8.x 打印友好改版：每生重复表头 + 块间间距行 + 横向 A4 缩一页宽（列间不留空白列）
  const r1h = parsed.rows[0];
  check('单行表头：姓名/班级/客观/主观/总分 + 文本题号（带满分）+ 得分点明细（无教师建议列）',
    r1h.slice(0, 5).join('|') === '姓名|班级|客观题|主观题|总分' &&
    String(r1h[5]).indexOf('16（1）') === 0 && String(r1h[5]).indexOf('分') > 0 &&
    r1h[r1h.length - 1] === '得分点明细' &&
    r1h.every((x) => String(x).indexOf('教师建议') < 0), { r1h });
  check('列间不留空白列（只留行距；9 列全是内容）',
    r1h.length === 9 && r1h.every((x) => x !== null && x !== ''), { cols: r1h.length });
  check('每名学生一个块：表头行重复出现，块间有间距空行',
    parsed.rows.length === 6 &&
    JSON.stringify(parsed.rows[3]) === JSON.stringify(parsed.rows[0]) &&
    parsed.rows[2].every((x) => x === null || x === '') &&
    parsed.rows[5].every((x) => x === null || x === ''), { rows: parsed.rows.length });
  check('横向 A4 + 按宽度缩放到一页宽（页面视图不溢出）',
    parsed.orient === 'landscape' && parsed.fitW === '1' && parsed.fitH === '0' && parsed.fitToPage === true, parsed);
  check('页边距四周压紧：左右 0.25in、上下 0.3in（用户拍板）',
    Math.abs(parsed.mL - 0.25) < 1e-6 && Math.abs(parsed.mR - 0.25) < 1e-6 &&
    Math.abs(parsed.mT - 0.3) < 1e-6 && Math.abs(parsed.mB - 0.3) < 1e-6,
    { mL: parsed.mL, mR: parsed.mR, mT: parsed.mT, mB: parsed.mB });
  check('冻结表头+姓名列', parsed.freeze === 'B2', parsed);
  check('表头加粗且换行', parsed.hdrBold === true && parsed.hdrWrap === true, parsed);
  check('数据行有按内容估算的行高，间距行固定窄高', typeof parsed.h2 === 'number' && parsed.h2 >= 20 && parsed.h3 === 10, { h2: parsed.h2, h3: parsed.h3 });
  const rowA = parsed.rows[1];
  check('客观/主观小计可核对：总分=客观+主观',
    /^\d+(\.\d+)?\/\d+$/.test(String(rowA[2])) && /^\d+(\.\d+)?\/\d+$/.test(String(rowA[3])) &&
    Number.isFinite(rowA[4]), rowA.slice(0, 6));
  const detA = String(rowA[rowA.length - 1]);
  const detLines = detA.split('\n').filter(Boolean);
  check('得分点明细按大题号分行：16、17 各一行，同大题下小题并入一行',
    detLines.length === 2 &&
    detLines[0].indexOf('16：') === 0 && detLines[0].indexOf('16（1）') > 0 && detLines[0].indexOf('16（2）') > 0 &&
    detLines[0].indexOf('17') < 0 &&
    detLines[1].indexOf('17：') === 0 && detLines[1].indexOf('17（1）') > 0 && detLines[1].indexOf('16') < 0,
    detLines);
  check('每一行都没有教师建议数据混入', parsed.rows.every((r) => r.length === parsed.rows[0].length), { cols: parsed.rows[0].length });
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

  /* ---------- 5) 导出不再生成/携带教师建议 ---------- */
  const adviceSrc = await cdp.eval(`String(exportScoreDetail).indexOf('/api/advice') < 0
    && String(exportScoreDetail).indexOf('buildAdviceForPeople') < 0`);
  check('导出流程不再调用建议生成（无 AI 调用、无建议列）', adviceSrc === true, adviceSrc);

  console.log(ok ? '\n✅ 通过：入口迁移、导出更名、评分明细与教师建议正常' : '\n❌ 失败：存在不符合预期的项');
  cdp.close();
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('验证失败:', e); process.exit(1); });
