'use strict';
/* 按题号指定判分接入（1.3.1）端到端校验：
 * 用两个独立的假模型服务（主 / 指定）分别记账，验证「拆组、合并、降级、熔断、
 * 越界字段丢弃、题号匹配口径、单次模式短路、条数与组数上限」全部成立。
 * 运行：node test/question-channel-check.js */

const http = require('http');
const { analyzeSheet, parseQuestionChannelRules, buildQuestionChannelIndex, matchQuestionChannel, groupByQuestionChannel, questionGroupLabel, QUESTION_RULE_LIMIT, QUESTION_ACCESS_GROUP_LIMIT } = require('../src/pipeline');

const results = [];
function check(name, cond, extra) {
  if (cond) { results.push('ok'); console.log('  ✓ ' + name); }
  else { results.push('fail'); console.log('  ✗ ' + name + (extra ? '\n      ' + JSON.stringify(extra) : '')); }
}

/* ---------------- 假模型服务 ---------------- */

const stores = {};   // port -> { calls: [] }
function listen(name, opts) {
  const conf = Object.assign({ status: 200, body: null, tag: 1 }, opts || {});
  const calls = [];
  stores[name] = { calls };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c });
    req.on('end', () => {
      let j = {};
      try { j = JSON.parse(raw) } catch (e) { j = {} }
      const messages = Array.isArray(j.messages) ? j.messages : [];
      const last = messages[messages.length - 1] || { content: '' };
      const parts = Array.isArray(last.content) ? last.content : [{ type: 'text', text: String(last.content) }];
      const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
      calls.push({ text, body: j, qids: qidsOf(text) });
      if (conf.status !== 200) {
        res.writeHead(conf.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(conf.body || { error: { message: 'boom' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: reply(text, conf.tag) } }] }));
    });
  });
  // Windows 保留端口段会让 listen(0) 随机报 EACCES：失败必须重试，否则整个套件静默挂死
  return new Promise((resolve, reject) => {
    let left = 8;
    const ok = () => { server.removeAllListeners('error'); resolve({ server, port: server.address().port, calls }); };
    const bad = (e) => {
      server.removeAllListeners('listening');
      if (left-- <= 0) return reject(e);
      setTimeout(() => { server.once('error', bad); server.once('listening', ok); server.listen(0, '127.0.0.1'); }, 80);
    };
    server.once('error', bad);
    server.once('listening', ok);
    server.listen(0, '127.0.0.1');
  });
}

const GRADE_MARK = '请为下列主观题打分';
const DED_MARK = '是否触发评分细则中写明的扣分要求';
const REGION_ONE = '一块答题区域';
const REGION_MANY = '请抄录下面这些「答题区域」图片';
const isRegionCall = (t) => t.indexOf(REGION_ONE) >= 0 || t.indexOf(REGION_MANY) >= 0;

function qidsOf(text) {
  const out = [];
  const re = /^题号：(.+)$/gm;
  let m;
  // 2.5.x 前缀缓存布局：判分/扣分请求里题号在「题目定义」与「本份作答」两区各出现一次，
  // 按请求归属判题要按去重后的集合比对（保持首次出现顺序）。
  while ((m = re.exec(text))) { const q = m[1].trim(); if (!out.includes(q)) out.push(q); }
  return out;
}

/** 按提示词判型：识别抄录 / 主观判分 / 扣分判定。分数由「应答的服务编号」编码，便于反查归属。 */
function reply(text, tag) {
  if(text.includes(REGION_MANY)){
    return JSON.stringify({results:['16','17','18','19'].map((qid,i)=>({region:i+1,qid,answer:'学生手写：'+qid+' 的答案内容，答出了氧化剂。',confidence:1}))});
  }
  if (isRegionCall(text)) {
    const qid = (text.match(/第 (\S+?) 题/) || [])[1] || '16';
    return '学生手写：' + qid + ' 的答案内容，答出了氧化剂。';
  }
  if (text.indexOf(GRADE_MARK) >= 0) return JSON.stringify({ results: resultsFor(text, 'score', tag) });
  if (text.indexOf(DED_MARK) >= 0) return JSON.stringify({ results: resultsFor(text, 'deduction', tag) });
  return '{}';
}
function resultsFor(text, field, tag) {
  return qidsOf(text).map((qid) => {
    const o = { qid };
    o[field] = field === 'score' ? tag : (tag === 1 ? 0.5 : 0);
    o.reason = '答出要点，按细则给分';
    o.uncertain = false;
    return o;
  });
}

/* ---------------- 夹具 ---------------- */

function chan(port, extra) {
  return Object.assign({
    channel: 'custom',
    baseUrl: 'http://127.0.0.1:' + port + '/v1',
    apiKey: 'k',
    model: 'main-model',
    authType: 'bearer',
    temperature: 0, maxTokens: 2048, timeoutMs: 8000, maxRetries: 0, concurrency: 1,
    passMode: 'two-pass', recognitionEngine: 'cloud'
  }, extra || {});
}
const Q16 = { id: '16', type: 'ai', points: 4, standard: '略', rubric: { text: '答出氧化剂得 4 分。' } };
const Q17 = { id: '17', type: 'ai', points: 4, standard: '略', rubric: { text: '答出还原剂得 4 分。' } };
const Q18 = { id: '18', type: 'exact', points: 2, standard: 'A', rubric: { text: '选项正确得 2 分；抄写材料扣 1 分。' } };
const Q19 = { id: '19', type: 'exact', points: 2, standard: 'B', rubric: { text: '选项正确得 2 分；书写潦草扣 1 分。' } };

function questions() {
  return JSON.parse(JSON.stringify([Q16, Q17, Q18, Q19]));
}
function grading(extra) {
  return Object.assign({
    questions: questions(), materials: {}, notes: '', confidenceThreshold: 0.75, rounding: 0.5, subject: '', stage: ''
  }, extra || {});
}
function sheet() {
  return {
    id: 's1', name: '张三-月考', pageCount: 1, columnMode: 'region',
    regions: ['16', '17', '18', '19'].map((qid, i) => ({
      dataUrl: 'data:image/png;base64,R' + (i + 1), qid, part: 1, partCount: 1, page: 1
    }))
  };
}
function collectLogger() {
  const lines = [];
  return { log: (m) => lines.push(String(m.message || m)), lines };
}

/* ---------------- 跑 ---------------- */

(async () => {
  const main = await listen('main');
  const sub = await listen('sub', { tag: 2 });
  const sub2 = await listen('sub2', { tag: 3 });
  const bad = await listen('bad', { status: 401, body: { error: { message: 'bad key' } } });

  const subChannel = { channel: 'custom', baseUrl: 'http://127.0.0.1:' + sub.port + '/v1', apiKey: 'k', model: 'sub-model' };
  const sub2Channel = { channel: 'custom', baseUrl: 'http://127.0.0.1:' + sub2.port + '/v1', apiKey: 'k', model: 'sub2-model' };
  const badChannel = { channel: 'custom', baseUrl: 'http://127.0.0.1:' + bad.port + '/v1', apiKey: 'k', model: 'dead-model' };

  /* 1. 不带规则：判分仍是一次请求，行为与 1.3.0 一致 */
  main.calls.length = 0; sub.calls.length = 0;
  await analyzeSheet({ sheet: sheet(), channel: chan(main.port), grading: grading(), logger: () => {} });
  const g1 = main.calls.filter((c) => c.text.indexOf(GRADE_MARK) >= 0);
  check('无规则时判分只发一次请求', g1.length === 1, { n: g1.length });
  check('一次请求包含全部主观题', g1.length === 1 && g1[0].qids.join(',') === '16,17', g1[0] && g1[0].qids);
  check('无规则时不碰指定接入', sub.calls.length === 0);

  /* 2. 题号「16」指向 sub：拆成两组，各自命中 */
  main.calls.length = 0; sub.calls.length = 0;
  let lg = collectLogger();
  const r2 = await analyzeSheet({
    sheet: sheet(), channel: chan(main.port),
    grading: grading({ questionChannels: [{ qid: '16', name: '本地备用', channel: subChannel }] }),
    logger: lg.log
  });
  const mainGrade = main.calls.filter((c) => c.text.indexOf(GRADE_MARK) >= 0);
  const subGrade = sub.calls.filter((c) => c.text.indexOf(GRADE_MARK) >= 0);
  check('指定接入各发一次判分请求', mainGrade.length === 1 && subGrade.length === 1, { main: mainGrade.length, sub: subGrade.length });
  check('主通道只收到未命中的题', mainGrade[0].qids.join(',') === '17', mainGrade[0].qids);
  check('指定接入只收到命中的题', subGrade[0].qids.join(',') === '16', subGrade[0].qids);
  const it16 = (r2.items || []).find((x) => String(x.qid) === '16');
  const it17 = (r2.items || []).find((x) => String(x.qid) === '17');
  check('两组分数都写回且来源可辨', it16 && it17 && it16.aiScore === 2 && it17.aiScore === 1, { i16: it16 && it16.aiScore, i17: it17 && it17.aiScore });
  check('日志说明按题接入生效', lg.lines.some((l) => l.indexOf('按题指定接入生效') >= 0 && l.indexOf('本地备用') >= 0), lg.lines);
  check('判分原文按组标注题号与存档名', /主观题判分原文（第 16 题 · 本地备用）/.test(r2.raw || ''), (r2.raw || '').slice(-120));

  /* 3. 多条规则指向同一接入 → 合并成一组，仍是一次请求 */
  main.calls.length = 0; sub.calls.length = 0;
  await analyzeSheet({
    sheet: sheet(), channel: chan(main.port),
    grading: grading({
      questionChannels: [
        { qid: '16', name: '本地备用', channel: subChannel },
        { qid: '17', name: '本地备用', channel: subChannel }
      ]
    }),
    logger: () => {}
  });
  check('同接入的多条规则合并为一次请求', sub.calls.filter((c) => c.text.indexOf(GRADE_MARK) >= 0).length === 1
    && sub.calls.filter((c) => c.text.indexOf(GRADE_MARK) >= 0)[0].qids.join(',') === '16,17',
  sub.calls.filter((c) => c.text.indexOf(GRADE_MARK) >= 0).map((c) => c.qids));
  check('合并后主通道不再收到主观题', main.calls.filter((c) => c.text.indexOf(GRADE_MARK) >= 0).length === 0);

  /* 4. 越界字段：passMode / concurrency / 识别引擎一律不带进指定接入 */
  main.calls.length = 0; sub.calls.length = 0;
  await analyzeSheet({
    sheet: sheet(), channel: chan(main.port),
    grading: grading({
      questionChannels: [{
        qid: '16', name: '越界', model: 'x',
        channel: Object.assign({}, subChannel, { passMode: 'single', concurrency: 8, recognitionEngine: 'local', recogCompat: true, evil: 'x' })
      }]
    }),
    logger: () => {}
  });
  const subBody = sub.calls.filter((c) => c.text.indexOf(GRADE_MARK) >= 0)[0];
  check('指定接入请求体不含 passMode/concurrency/evil', subBody
    && subBody.body.passMode === undefined && subBody.body.evil === undefined
    && JSON.stringify(subBody.body).indexOf('single') < 0, subBody && Object.keys(subBody.body));
  check('指定接入仍走两段流程（识别请求未被改写）',
    main.calls.filter((c) => isRegionCall(c.text)).length === 1
    && main.calls.filter((c) => isRegionCall(c.text))[0].text.indexOf('16') >= 0,
    main.calls.map((c) => (isRegionCall(c.text) ? '识别' : c.text.indexOf(GRADE_MARK) >= 0 ? '判分' : '其它')));

  /* 5. 指定接入连不通 → 降级主通道重判，成绩仍有效 */
  main.calls.length = 0; bad.calls.length = 0;
  lg = collectLogger();
  const qchState = { dead: new Set() };
  const r5 = await analyzeSheet({
    sheet: sheet(), channel: chan(main.port), qchState,
    grading: grading({ questionChannels: [{ qid: '16', name: '坏接入', channel: badChannel }] }),
    logger: lg.log
  });
  const it5 = (r5.items || []).find((x) => String(x.qid) === '16');
  check('指定接入失败后该题仍有分', r5.status === 'done' && it5 && it5.aiScore === 1, { status: r5.status, ai: it5 && it5.aiScore });
  check('降级日志写明改用主通道', lg.lines.some((l) => l.indexOf('已改用主通道重判') >= 0), lg.lines);
  check('坏接入被熔断记入 dead', qchState.dead.size === 1, Array.from(qchState.dead));
  check('坏接入确实被请求过一次', bad.calls.length === 1, { n: bad.calls.length });

  /* 6. 同批第二份卷子：熔断后不再重复请求坏接入 */
  bad.calls.length = 0;
  await analyzeSheet({
    sheet: sheet(), channel: chan(main.port), qchState,
    grading: grading({ questionChannels: [{ qid: '16', name: '坏接入', channel: badChannel }] }),
    logger: () => {}
  });
  check('熔断后本批后续答卷不再请求坏接入', bad.calls.length === 0, { n: bad.calls.length });

  /* 7. 单次调用模式：规则不生效，且给出提示 */
  main.calls.length = 0; sub.calls.length = 0;
  lg = collectLogger();
  await analyzeSheet({
    sheet: sheet(), channel: chan(main.port, { passMode: 'single' }),
    grading: grading({ questionChannels: [{ qid: '16', name: '本地备用', channel: subChannel }] }),
    logger: lg.log
  });
  check('单次调用模式下不碰指定接入', sub.calls.length === 0, { n: sub.calls.length });
  check('单次调用模式给出「不生效」提示', lg.lines.some((l) => l.indexOf('单次调用') >= 0 && l.indexOf('不生效') >= 0), lg.lines);

  /* 8. 扣分环节同样按接入分组 */
  main.calls.length = 0; sub.calls.length = 0;
  await analyzeSheet({
    sheet: sheet(), channel: chan(main.port),
    grading: grading({ questionChannels: [{ qid: '18', name: '本地备用', channel: subChannel }] }),
    logger: () => {}
  });
  const mainDed = main.calls.filter((c) => c.text.indexOf(DED_MARK) >= 0);
  const subDed = sub.calls.filter((c) => c.text.indexOf(DED_MARK) >= 0);
  check('扣分环节拆成两组', mainDed.length === 1 && subDed.length === 1, { main: mainDed.length, sub: subDed.length });
  check('扣分按题号各归其组', mainDed[0].qids.join(',') === '19' && subDed[0].qids.join(',') === '18',
    { main: mainDed[0].qids, sub: subDed[0].qids });
  check('扣分原文按组标注', /扣分判定原文（第 18 题 · 本地备用）/.test((await analyzeSheet({
    sheet: sheet(), channel: chan(main.port),
    grading: grading({ questionChannels: [{ qid: '18', name: '本地备用', channel: subChannel }] }),
    logger: () => {}
  })).raw || ''), '');

  /* 9. 题号匹配口径（纯函数） */
  const idx = buildQuestionChannelIndex([
    { qid: '16', name: '整题', channel: subChannel },
    { qid: '20（2）', name: '小问', channel: subChannel }
  ]);
  const hitOf = (qid) => { const r = matchQuestionChannel(idx, qid); return r ? r.name : '' };
  check('写「16」覆盖全题各小问', ['16', '16(1)', '16（2）', '16③'].every((q) => hitOf(q) === '整题'),
    ['16', '16(1)', '16（2）', '16③'].map(hitOf));
  check('写「20（2）」只覆盖该小问', hitOf('20（2）') === '小问' && hitOf('20(3)') === '' && hitOf('20') === '',
    ['20（2）', '20(3)', '20'].map(hitOf));
  check('未配规则题号不命中', hitOf('17') === '' && hitOf('') === '');

  /* 10. 清洗与上限（纯函数） */
  const many = [];
  for (let i = 1; i <= 25; i++) many.push({ qid: String(i), name: 'n' + i, channel: { baseUrl: 'http://x' + i + '/v1', model: 'm' + i } });
  const capped = parseQuestionChannelRules(many);
  check('不同接入超过上限后丢弃多余规则', capped.length === QUESTION_ACCESS_GROUP_LIMIT, { n: capped.length, limit: QUESTION_ACCESS_GROUP_LIMIT });
  const sameAccess = [];
  for (let i = 1; i <= 25; i++) sameAccess.push({ qid: String(i), name: '同一接入', channel: { baseUrl: 'http://x/v1', model: 'm' } });
  const capped2 = parseQuestionChannelRules(sameAccess);
  check('同一接入可配满 ' + QUESTION_RULE_LIMIT + ' 条', capped2.length === QUESTION_RULE_LIMIT, { n: capped2.length });
  check('题号去重（同键只留一条）', parseQuestionChannelRules([
    { qid: '16', channel: subChannel }, { qid: '16', channel: subChannel }
  ]).length === 1);
  check('空 / 类型错 / 缺 channel 的规则全丢', parseQuestionChannelRules([
    null, 3, 'x', { qid: '', channel: subChannel }, { qid: '  ', channel: subChannel }, { qid: '16' }
  ]).length === 0);
  check('无数字题号（如「材料一」）也可配，与题号归一化口径一致', parseQuestionChannelRules([
    { qid: '材料一', channel: subChannel }
  ]).length === 1);
  const once = parseQuestionChannelRules([{ qid: '16', name: '幂等', channel: subChannel }]);
  check('清洗幂等（再过一遍不变）', JSON.stringify(parseQuestionChannelRules(once)) === JSON.stringify(once), once);
  check('Key 留在规则通道里但不进日志', groupByQuestionChannel(chan(main.port), buildQuestionChannelIndex(once),
    [{ question: { id: '16' } }], new Set())[0].chan.apiKey === 'k');

  /* 11. 组标签文案 */
  const labeled = groupByQuestionChannel(chan(main.port), buildQuestionChannelIndex([
    { qid: '16', name: '本地备用', channel: subChannel },
    { qid: '17', name: '本地备用', channel: subChannel }
  ]), [{ question: { id: '16' } }, { question: { id: '17' } }, { question: { id: '18' } }], new Set());
  check('同接入合并后标签列出全部题号', questionGroupLabel(labeled[1]) === '第 16、17 题 →「本地备用 · sub-model」', questionGroupLabel(labeled[1]));
  check('主通道组无标签', questionGroupLabel(labeled[0]) === '');

  ;[main, sub, sub2, bad].forEach((s) => s.server.close());
  const failed = results.filter((r) => r === 'fail').length;
  console.log('\n合计 ' + results.length + ' 项，失败 ' + failed + ' 项');
  process.exit(failed ? 1 : 0);
})();
