'use strict';

/**
 * 细则可懂度体检（1.3.6 起，1.3.8 收窄）+ 让模型看一遍细则（1.3.8）。
 *
 * 运行方式：
 *   RUN_TEST=rubric-clarity-check.js RUN_PORT=5354 RUN_CDP=9354 node test/.tmp-runner.js
 *   或 CDP_PORT=<cdp> APP_URL=<url> node test/rubric-clarity-check.js
 *
 * 覆盖：
 *   1) 静态只报三件绝不会错的事：主观题细则为空、细则声明的满分与题目分值不一致、
 *      细则里出现同一大题别的小问题号；
 *   2) 1.3.8 起交给模型的写法，静态必须一条都不报（模糊词、只扣分、要点重叠、
 *      写死用词、一整段不分点、分点合计超纲）——1.3.6/1.3.7 的误报正来自这里；
 *   3) 两位老师的真实细则原文（整段叙述 8 分题 / 按点叙述 6 分题）一条都不报；
 *   4) 题目行下方摘要、弹窗内清单、边打字边更新、不改用户的字、不拦阅卷；
 *   5) 「让模型看一遍」：演示通道拒绝、成功出条目、能回答"没问题"、返回垃圾时只说看不了、
 *      同一条细则不重复花钱、改一个字才重新问。
 */
const http = require('http');
const CDP_PORT = Number(process.env.CDP_PORT || 9354);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5354/';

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
      const detail = (d.exception && (d.exception.description || d.exception.value)) || d.text;
      throw new Error(detail + (d.lineNumber !== undefined ? ` (line ${d.lineNumber})` : ''));
    }
    return r.result.value;
  }
}

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + '\n      ' + JSON.stringify(detail)); }
}

// 页面里批量跑静态核对：每题返回命中的提示文字
const runCases = async (cdp, cases) => JSON.parse(await cdp.eval(`(function(){
  const questions = ${JSON.stringify(cases)}.map(function(c,i){
    return { id: c.id || ('T' + (i+1)), label:'', type: c.type || 'ai', points: c.points || 0, standard: c.standard || '',
             rubric: { text: c.text || '' } };
  });
  return JSON.stringify(questions.map(function(q){
    return rubricClarityFindings(q, questions).map(function(f){ return f.label; });
  }));
})()`));

/* ---------------- 假 OpenAI 兼容服务（模型审阅用，按提示词内容分派） ---------------- */
const modelCalls = [];
let modelMode = 'ok';
const MODEL_OK = JSON.stringify({ questions: [
  { quote: '言之有理即可', stuck: '这句话我理解成两种意思都能判，但两种判法分数会差', fix: '答出任意一点给 1 分，本题最多 2 分' }
] });
const MODEL_EMPTY = JSON.stringify({ questions: [] });
const modelServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let j = null;
    try { j = JSON.parse(raw); } catch (e) { /* 忽略 */ }
    const messages = j && Array.isArray(j.messages) ? j.messages : [];
    modelCalls.push(messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))).join('\n'));
    const content = modelMode === 'empty' ? MODEL_EMPTY : modelMode === 'garbage' ? '我觉得这份细则写得挺好的。' : MODEL_OK;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { total_tokens: 12 } }));
  });
});
let modelPort = 0;
// Windows 的保留端口段会让 listen(0) 随机报 EACCES：必须带失败重试，否则整个套件静默挂死
function listenWithRetry(srv, tries) {
  return new Promise((resolve, reject) => {
    let left = tries || 8;
    const ok = () => { srv.removeAllListeners('error'); resolve(srv.address().port); };
    const bad = (e) => {
      srv.removeAllListeners('listening');
      if (left-- <= 0) return reject(e);
      setTimeout(() => { srv.once('error', bad); srv.once('listening', ok); srv.listen(0, '127.0.0.1'); }, 80);
    };
    srv.once('error', bad);
    srv.once('listening', ok);
    srv.listen(0, '127.0.0.1');
  });
}
(async () => {
  modelPort = await listenWithRetry(modelServer);
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  if (!page) throw new Error('未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`document.readyState === 'complete' && typeof rubricClarityFindings === 'function'`)) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  console.log('\n[静态只报三条硬事实]');
  const hard = await runCases(cdp, [
    { id: 'H1', text: '' },
    { id: 'H2', type: 'exact', text: '' },
    { id: 'H3', points: 8, text: '本题满分10分。① 答出背景给 5 分；② 答出影响给 5 分。' },
    { id: 'H4', points: 6, text: '本题满分6分。① 答出赋税货币化给 3 分；② 答出以资产为宗给 3 分。' },
    { id: '16（1）', points: 3, text: '16（2）：答出变法内容给 3 分。' },
    { id: '16（2）', points: 3, text: '答出变法图强给 3 分。' }
  ]);
  check('主观题细则为空 → 报', (hard[0] || []).some(x => /还没有写评分细则/.test(x)), hard[0]);
  check('客观题细则为空 → 不报（没人要求选择题写细则）', (hard[1] || []).length === 0, hard[1]);
  check('细则声明满分 10 分而题目分值 8 分 → 报', (hard[2] || []).some(x => /细则里写的是满分 10 分，题目分值填的是 8 分/.test(x)), hard[2]);
  check('声明与分值一致 → 一条都不报', (hard[3] || []).length === 0, hard[3]);
  check('细则里写着别的小问题号 → 报可能抄串行', (hard[4] || []).some(x => /这道 16（1） 的细则里写到了 16（2）/.test(x)), hard[4]);
  check('各写各的小问 → 不报（判分提示词本来就带题号）', (hard[5] || []).length === 0, hard[5]);

  console.log('\n[交给模型的写法：静态必须一条都不报]');
  const quiet = await runCases(cdp, [
    { id: 'Q1', points: 6, text: '结合史实言之有理即可，酌情给分。' },
    { id: 'Q2', points: 6, text: '错别字扣 1 分，照抄材料扣分。' },
    { id: 'Q3', points: 3, text: '① 指出时代背景给 1 分\n② 写出社会背景的表现给 2 分' },
    { id: 'Q4', points: 4, text: '必须出现「两税法」三个字才给分。' },
    { id: 'Q5', points: 10, text: '本题看学生对变法背景的把握，先要能说出战国时期各国争霸的压力，再说商鞅个人入秦的经过，然后要能指出变法内容里废井田开阡陌与军功爵两部分对旧贵族的冲击，最后还要评价这些措施对秦统一的推动作用以及对后世中央集权制度的影响。' },
    { id: 'Q6', points: 2, text: '① 政治背景给 3 分\n② 经济背景给 2 分' }
  ]);
  check('「言之有理／酌情」不再由静态挑（1.3.6 曾误报）', (quiet[0] || []).length === 0, quiet[0]);
  check('只写扣分不再由静态挑', (quiet[1] || []).length === 0, quiet[1]);
  check('要点重叠不再由静态挑', (quiet[2] || []).length === 0, quiet[2]);
  check('写死必须出现的词不再由静态挑', (quiet[3] || []).length === 0, quiet[3]);
  check('一整段不分点不再由静态挑', (quiet[4] || []).length === 0, quiet[4]);
  check('分点合计超过分值也不再由静态做算术', (quiet[5] || []).length === 0, quiet[5]);

  console.log('\n[真实细则原文：一位老师的整段写法与按点写法]');
  const REAL_1 = "本题满分8分。第一问系统组成4分：输水系统、储水系统、净化系统、分水系统，每点1分；学生答“水渠引水”“拱形储水库”“水窖净化”“分水池”等具体设施并指向对应系统者，同样给分，只写设施名称未指明系统功能的可给0.5分或不给分。第二问特点4分：因地制宜、科学完备（不同地质用石灰陶土碎砖或石块铺设、交叉形状设计、自然自流等）2分；注重管理（详细的渠道管理制度保证供水稳定）2分，答出“技术先进”“体系完整”“制度化、可持续”等相近意思同样给分。区分照抄与概括：大段抄录材料原文而未归纳出系统名称与特点者，最多给3分；能概括提炼则按点给满。总分不超过8分。";
  const REAL_2 = "本题满分6分，设3个得分点，每点2分。①满足关中地区（都邑消费与人口增长）的粮食需求，可由漕粟量由数十万石增至400万石仍不敷用推出；②渠下民田万余顷可灌溉农田、发展农业（“益肥关中之地，得谷”）；③提高运输效率、节省漕卒与运费成本（“损漕省卒”“大便利”）。学生答案意思与上述要点一致而表述不同，同样给满分；仅笼统写“便于漕运”“发展经济”而未指向粮食需求、灌溉农业、效率成本任一方面，该点不给分。区分照抄与概括：整段照搬材料原句（如抄写郑当时建议全文）而无提炼者，该点最多给1分；能用材料信息概括出要点即给该点满分。三点全对得6分，答出两点得4分，一点得2分，总分不超过6分。";
  const real = await runCases(cdp, [
    { id: '16', points: 8, text: REAL_1 },
    { id: '17', points: 6, text: REAL_2 }
  ]);
  check('整段叙述型真实细则：0 条（1.3.6 曾报 24.5 分超纲）', (real[0] || []).length === 0, real[0]);
  check('按点叙述型真实细则：0 条（1.3.6 曾报 21 分超纲）', (real[1] || []).length === 0, real[1]);

  console.log('\n[行摘要与弹窗清单]');
  const dom = JSON.parse(await cdp.eval(`(function(){
    switchModule('grading');
    state.grading.questions = [
      { id:'16（1）', label:'', type:'ai', points:8, standard:'', rubric:{ text:'本题满分10分。① 答出背景给 5 分；② 答出影响给 5 分。' } },
      { id:'16（2）', label:'', type:'ai', points:8, standard:'', rubric:{ text:'本题满分8分。① 答出内容给 4 分；② 答出影响给 4 分。' } }
    ];
    renderRules();
    const lines = Array.from(document.querySelectorAll('#rulesBody .rule-row-check'));
    lines[0].querySelector('button').click();
    const box = document.querySelector('#questionEditorBody .q-rubric-check');
    return JSON.stringify({
      lineCount: lines.length,
      firstLine: lines[0] && lines[0].getClientRects().length > 0,
      lineText: lines[0].textContent,
      modalOpen: !document.getElementById('questionEditorModal').hidden,
      checkBoxVisible: box && !box.hidden && box.getClientRects().length > 0,
      boxItems: box ? box.querySelectorAll('.q-check-item').length : 0,
      hasFix: box ? /建议：/.test(box.textContent) : false,
      reviewBtn: !!document.querySelector('#questionEditorBody .q-review-btn')
    });
  })()`));
  check('只有真不一致的题才生成摘要行', dom.lineCount === 1 && dom.firstLine, dom);
  check('摘要行写成「细则有 N 处可能判不稳 · 看建议」', /细则有 1 处可能判不稳 · 看建议/.test(dom.lineText), dom);
  check('点摘要行打开弹窗并显示建议清单', dom.modalOpen && dom.checkBoxVisible && dom.boxItems === 1 && dom.hasFix, dom);
  check('弹窗内有「让模型看一遍细则」入口', dom.reviewBtn === true, dom);

  console.log('\n[边打字边更新]');
  const live = JSON.parse(await cdp.eval(`(function(){
    const ta = document.querySelector('#questionEditorBody .rb-text');
    ta.value = '本题满分8分。① 答出赋税货币化给 4 分；② 答出以资产为宗给 4 分。';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const box = document.querySelector('#questionEditorBody .q-rubric-check');
    const afterClean = { hidden: box.hidden, rows: box.querySelectorAll('.q-check-item').length, text: state.grading.questions[0].rubric.text,
                          hintGone: !document.querySelector('#rulesBody .rule-row-check[data-q-index="0"]') };
    ta.value = '本题满分10分。① 答出赋税货币化给 5 分；② 答出以资产为宗给 5 分。';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const back = { rows: box.querySelectorAll('.q-check-item').length, hidden: box.hidden };
    const rowHint = document.querySelector('#rulesBody .rule-row-check[data-q-index="0"]');
    return JSON.stringify({ afterClean, back, rowHintText: rowHint ? rowHint.textContent : '' });
  })()`));
  check('改成一致后清单当场消失', live.afterClean.hidden === true && live.afterClean.rows === 0, live);
  check('一致后摘要行也撤掉', live.afterClean.hintGone === true, live);
  check('又写回不一致时清单重新出现', live.back.rows === 1 && live.back.hidden === false, live);
  check('行下方摘要同步更新', /细则有 1 处可能判不稳/.test(live.rowHintText), live);
  check('体检不改用户写的字', live.afterClean.text === '本题满分8分。① 答出赋税货币化给 4 分；② 答出以资产为宗给 4 分。', live);

  console.log('\n[让模型看一遍：演示通道先拒绝]');
  const demo = JSON.parse(await cdp.eval(`(async function(){
    state.channel.channel = 'demo';
    const btn = document.querySelector('#questionEditorBody .q-review-btn');
    btn.click();
    await new Promise(function(r){ setTimeout(r, 300); });
    return JSON.stringify({ note: document.querySelector('#questionEditorBody .q-review-note').textContent,
                            items: document.querySelectorAll('#questionEditorBody .q-review-item').length });
  })()`));
  check('演示通道说清楚"没有真实模型可问"，不出假结果', /演示通道/.test(demo.note) && demo.items === 0, demo);

  console.log('\n[让模型看一遍：配好接口]');
  await cdp.eval(`(function(){
    state.channel = Object.assign({}, state.channel, {
      channel: 'custom', baseUrl: 'http://127.0.0.1:` + modelPort + `', apiKey: 'k', model: 'm', timeoutMs: 8000, maxRetries: 0 });
    return true;
  })()`);
  const ok = JSON.parse(await cdp.eval(`(async function(){
    const btn = document.querySelector('#questionEditorBody .q-review-btn');
    btn.click();
    const during = { disabled: btn.disabled, note: document.querySelector('#questionEditorBody .q-review-note').textContent };
    for (var i = 0; i < 60; i++) {
      await new Promise(function(r){ setTimeout(r, 100); });
      if (document.querySelectorAll('#questionEditorBody .q-review-item').length) break;
    }
    const items = Array.from(document.querySelectorAll('#questionEditorBody .q-review-item')).map(function(n){ return n.textContent; });
    btn.click();  // 同一条细则再点一次，应该走缓存
    await new Promise(function(r){ setTimeout(r, 200); });
    return JSON.stringify({ during: during, items: items,
      note: document.querySelector('#questionEditorBody .q-review-note').textContent,
      disabledAfter: btn.disabled,
      quote: (document.querySelector('#questionEditorBody .q-review-quote')||{}).textContent });
  })()`));
  check('等待期间按钮禁用并给出进行中提示', ok.during.disabled === true && /正在读/.test(ok.during.note), ok);
  check('模型提出的疑问按「引用 + 卡在哪 + 可以这么写」呈现',
    ok.items.length === 1 && /卡在哪：/.test(ok.items[0]) && /可以这么写：/.test(ok.items[0]) && /「言之有理即可」/.test(ok.quote || ''), ok);
  check('看完后按钮恢复可用', ok.disabledAfter === false, ok);
  check('同一条细则不重复调用模型（不重复花钱）', modelCalls.length === 1, { calls: modelCalls.length, ok: ok });

  console.log('\n[让模型看一遍：改一个字才重新问]');
  const again = JSON.parse(await cdp.eval(`(async function(){
    const ta = document.querySelector('#questionEditorBody .rb-text');
    ta.value = '本题满分8分。① 答出赋税货币化给 4 分；② 言之有理即可给分。';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const cleared = { items: document.querySelectorAll('#questionEditorBody .q-review-item').length,
                      note: document.querySelector('#questionEditorBody .q-review-note').textContent };
    const btn = document.querySelector('#questionEditorBody .q-review-btn');
    btn.click();
    for (var i = 0; i < 60; i++) {
      await new Promise(function(r){ setTimeout(r, 100); });
      if (document.querySelectorAll('#questionEditorBody .q-review-item').length) break;
    }
    return JSON.stringify({ cleared: cleared, items: document.querySelectorAll('#questionEditorBody .q-review-item').length });
  })()`));
  check('改动细则后旧结果当场清空', again.cleared.items === 0 && again.cleared.note === '', again);
  check('改动后才重新调用模型', again.items === 1 && modelCalls.length === 2, { again, calls: modelCalls.length });

  console.log('\n[让模型看一遍：能回答"没问题"]');
  modelMode = 'empty';
  const none = JSON.parse(await cdp.eval(`(async function(){
    const ta = document.querySelector('#questionEditorBody .rb-text');
    ta.value = '本题满分8分。① 答出赋税货币化给 4 分；② 答出以资产为宗给 4 分。';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const btn = document.querySelector('#questionEditorBody .q-review-btn');
    btn.click();
    for (var i = 0; i < 60; i++) {
      await new Promise(function(r){ setTimeout(r, 100); });
      if (document.querySelector('#questionEditorBody .q-review-ok')) break;
    }
    return JSON.stringify({ ok: (document.querySelector('#questionEditorBody .q-review-ok')||{}).textContent || '',
                            items: document.querySelectorAll('#questionEditorBody .q-review-item').length });
  })()`));
  check('模型说能稳定判分时如实说，不硬凑问题', /可以稳定判分/.test(none.ok) && none.items === 0, none);

  console.log('\n[让模型看一遍：失败不吓人]');
  modelMode = 'garbage';
  const bad = JSON.parse(await cdp.eval(`(async function(){
    const ta = document.querySelector('#questionEditorBody .rb-text');
    ta.value = '本题满分8分。① 答出背景给 4 分；② 言之有理即可。';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const btn = document.querySelector('#questionEditorBody .q-review-btn');
    btn.click();
    for (var i = 0; i < 80; i++) {
      await new Promise(function(r){ setTimeout(r, 100); });
      if (/看不了|不受影响/.test(document.querySelector('#questionEditorBody .q-review-note').textContent)) break;
    }
    return JSON.stringify({ note: document.querySelector('#questionEditorBody .q-review-note').textContent,
                            items: document.querySelectorAll('#questionEditorBody .q-review-item').length,
                            disabled: btn.disabled, text: state.grading.questions[0].rubric.text });
  })()`));
  check('模型返回大白话时只说暂时看不了，不报错误堆栈',
    /暂时|不受影响/.test(bad.note) && bad.items === 0 && !/Error|undefined/.test(bad.note), bad);
  check('失败后按钮仍可用、细则一字未改',
    bad.disabled === false && /言之有理即可/.test(bad.text), bad);

  console.log('\n[不拦阅卷]');
  const gate = JSON.parse(await cdp.eval(`(function(){
    const btn = document.getElementById('btnRun');
    return JSON.stringify({ stage: state.runStage, disabled: !!btn.disabled, label: btn.textContent.trim() });
  })()`));
  check('有问题也照常允许开始阅卷，按钮不被禁', gate.disabled === false && gate.stage === 'idle' && /阅卷/.test(gate.label), gate);

  console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
  modelServer.close();
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err && err.stack || err); modelServer.close(); process.exit(1); });
