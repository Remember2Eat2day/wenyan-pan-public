'use strict';

/**
 * 图形作答题（理科结构式 / 受力图 / 函数图像 / 系谱图）链路回归。
 * 运行：node test/visual-question.test.js
 *
 * 要护住的是两件事：
 *   ① 判分必须真的看到学生原图——两步流程里识别只登记「画没画」，图形靠判分阶段附图；
 *   ② 没勾图形作答的卷子，提示词必须逐字不变——不能为了一个新功能给所有科目引入回归面。
 */

const test = require('node:test');
const assert = require('node:assert');
const { buildAiGradingMessages, buildRegionOcrMessages, buildReferenceRubricMessages } = require('../src/prompts');
const { collectVisualImages } = require('../src/pipeline');
const { buildAssistantMessages } = require('../src/assistant');
const { gradeSheet } = require('../src/grader');
const { loadApp } = require('./app-sandbox');

const IMG = 'data:image/png;base64,AAAA';
const qVisual = { id: '17', type: 'ai', points: 6, standard: '苯环结构', visual: true, rubric: { text: '环正确 3 分，取代基位置 3 分' } };
const qPlain = { id: '18', type: 'ai', points: 4, standard: '二氧化碳', rubric: { text: '化学式正确 4 分' } };

function items() {
  return [
    { question: qVisual, answer: '已作图', confidence: 0.9 },
    { question: qPlain, answer: 'CO₂', confidence: 0.95 }
  ];
}

test('没有图形题时判分提示词保持纯文本，且不含图形规则', () => {
  const msgs = buildAiGradingMessages({ items: items().map((x) => Object.assign({}, x, { question: qPlain })) });
  assert.strictEqual(typeof msgs[1].content, 'string', '无图形题时 content 必须仍是字符串');
  assert.ok(msgs[1].content.indexOf('图形作答') < 0, '不该出现图形题规则');
  assert.ok(msgs[1].content.indexOf('certainty') < 0, '不该要求模型输出把握度字段');
});

test('有图形题且有原图：附图随消息发出，规则与 certainty 字段就位', () => {
  const msgs = buildAiGradingMessages({ items: items(), images: [{ qid: '17', urls: [IMG], refUrl: '' }] });
  const user = msgs[1];
  assert.ok(Array.isArray(user.content), '带图时 content 应转为多模态数组');
  const imgs = user.content.filter((p) => p.type === 'image_url');
  assert.strictEqual(imgs.length, 1, '只附该题的原图');
  assert.strictEqual(imgs[0].image_url.url, IMG);
  const text = user.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  assert.ok(text.indexOf('图形作答，见附图') >= 0, '题头要标明这题看图判');
  assert.ok(text.indexOf('忽略识别文字') >= 0, '要禁止模型按转录文字判分');
  assert.ok(text.indexOf('"certainty"') >= 0, '输出结构要带把握度字段');
});

test('图形题但一张图都取不到：退回纯文本，不附假图', () => {
  const msgs = buildAiGradingMessages({ items: items(), images: [] });
  assert.strictEqual(typeof msgs[1].content, 'string', '没图就当普通题走，不能凭空造规则');
});

test('识别提示词只对勾了图形作答的题加"不要转录"标注', () => {
  const withVisual = buildRegionOcrMessages({
    questions: [qVisual, qPlain], regions: [{ index: 1, qid: '17' }, { index: 2, qid: '18' }]
  });
  const text = JSON.stringify(withVisual);
  assert.ok(text.indexOf('图形作答题') >= 0, '图形题应标注不要转录');
  assert.ok(text.indexOf('不要把图形转录成文字') >= 0);
  const plainOnly = buildRegionOcrMessages({ questions: [qPlain], regions: [{ index: 1, qid: '18' }] });
  assert.ok(JSON.stringify(plainOnly).indexOf('图形作答题') < 0, '未勾选的卷子提示词不该出现该标注');
});

test('grader：图形题按模型把握度决定是否要求复核', () => {
  const run = (certainty) => {
    const q = Object.assign({}, qVisual, { __aiResult: { score: 4, reason: '看到苯环，缺取代基位置', certainty } });
    const out = gradeSheet([q], [{ qid: '17', answer: '已作图', confidence: 0.9, aiCertainty: certainty }], { confidenceThreshold: 0.75 });
    return out.results[0];
  };
  const low = run(0.4);
  assert.strictEqual(low.needsAttention, true, '把握度低于阈值要亮有提示');
  assert.ok(low.infoNotes.some((n) => n.indexOf('0.40') >= 0 && n.indexOf('复核') >= 0), '提示要写明把握度：' + JSON.stringify(low.infoNotes));
  assert.strictEqual(low.score, 4, '只标记不拦分，分数照给');

  const high = run(0.92);
  assert.notStrictEqual(high.needsAttention, true, '把握度够高不该打扰老师');

  const missing = run(undefined);
  assert.strictEqual(missing.needsAttention, true, '模型没给把握度时按低把握处理');
});

test('grader：图形题的"已作图"不被当成作答为空', () => {
  const q = Object.assign({}, qVisual, { __aiResult: { score: 3, reason: '环正确，取代基缺', certainty: 0.8 } });
  const out = gradeSheet([q], [{ qid: '17', answer: '', confidence: 0.9, aiCertainty: 0.8 }], {});
  const r = out.results[0];
  assert.notStrictEqual(r.zeroReason, 'blank', '识别留空是设计如此，不能报「未作答」');
  assert.strictEqual(r.score, 3);
});

/* ============ B1-a：参考答案图随题目走 ============ */

test('取图：region 裁图优先、严禁整页回退、非图形题不取、坏参考图丢弃', () => {
  const qs = [
    { id: '17', visual: true },
    { id: '18', visual: true },
    { id: '19', visual: true },
    { id: '20', visual: true },
    { id: '21' }
  ];
  const sheet = {
    regions: ['18','19','20'].map(qid=>({qid,dataUrl:'data:image/png;base64,R'+qid})).concat([{ qid: '17', dataUrl: 'data:image/png;base64,R17' }, { qid: '17', dataUrl: 'data:image/png;base64,R17b' }]),
    pages: ['data:image/png;base64,page1']
  };
  qs[1].refImage = 'data:image/jpeg;base64,REF18';
  qs[3].refImage = 'javascript:alert(1)';
  const out = collectVisualImages(qs, sheet);
  const byQid = out.reduce((m, x) => { m[x.qid] = x; return m; }, {});
  assert.deepStrictEqual(byQid['17'].urls, ['data:image/png;base64,R17', 'data:image/png;base64,R17b'],
    '同一题圈了几块就发几块——只发第一块会让另一半作答静默不判');
  assert.deepStrictEqual(byQid['18'].urls, ['data:image/png;base64,R18'], '仅返回对应题区');
  assert.strictEqual(byQid['18'].refUrl, 'data:image/jpeg;base64,REF18', '参考图应带上');
  assert.strictEqual(byQid['19'].refUrl, '', '没上传参考图就是空串');
  assert.strictEqual(byQid['20'].refUrl, '', '非 data:image 前缀的值一律不当图用');
  assert.ok(!byQid['21'], '未勾选图形作答的题不该附图');
});

test('一张图都取不到的图形题不进列表，提示词因此与旧版一致', () => {
  const out = collectVisualImages([{ id: '17', visual: true }], { regions: [], pages: [] });
  assert.deepStrictEqual(out, []);
});

test('带参考图时：先参考图后学生图，并追加等价画法那条规则', () => {
  const msgs = buildAiGradingMessages({
    items: [{ question: qVisual, answer: '已作图', confidence: 0.9 }],
    images: [{ qid: '17', urls: ['data:image/png;base64,STU'], refUrl: 'data:image/png;base64,REF' }]
  });
  const parts = msgs[1].content.filter((p) => p.type === 'image_url').map((p) => p.image_url.url);
  assert.deepStrictEqual(parts, ['data:image/png;base64,REF', 'data:image/png;base64,STU'], '参考图必须在学生图之前');
  const text = msgs[1].content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  assert.ok(text.indexOf('参考答案图') >= 0 && text.indexOf('学生作答原图') >= 0, '每张图都要标明是什么图');
  assert.ok(text.indexOf('第一张是**参考答案图**') >= 0, '要告诉模型按参考图核对并承认等价画法');
});

test('只有学生图时不追加参考图规则，编号也不跳号', () => {
  const msgs = buildAiGradingMessages({
    items: [{ question: qVisual, answer: '已作图', confidence: 0.9 }],
    images: [{ qid: '17', urls: ['data:image/png;base64,STU'], refUrl: '' }]
  });
  const text = msgs[1].content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  assert.ok(text.indexOf('参考答案图') < 0, '没参考图就别提它');
  const nums = [...text.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  assert.deepStrictEqual(nums, nums.map((_, i) => i + 1), '规则编号必须连续无空号：' + nums.join(','));
  assert.ok(text.indexOf('certainty 是你对该题判分的把握') >= 0, '把握度那条仍要在');
});

test('参考图字节估算与全卷合计（排除当前题，替换时不重复计数）', () => {
  const { app, store } = loadApp();
  const url = 'data:image/jpeg;base64,' + 'A'.repeat(400);
  store['answer-sheet-grader.settings.v1'] = JSON.stringify({
    grading: { questions: [{ id: '17', visual: true, refImage: url }, { id: '18', visual: true, refImage: url }, { id: '19', visual: true }] }
  });
  app.loadSettings();
  assert.strictEqual(app.refImageBytes(url), 300, 'base64 每 4 字符约 3 字节');
  assert.strictEqual(app.refImageTotalBytes(0), 300, '排除第 17 题后只剩第 18 题');
  assert.strictEqual(app.refImageTotalBytes(), 600);
  assert.strictEqual(app.refImageBytes(''), 0, '空值不算字节');
  assert.strictEqual(app.refImageBytes('not-a-data-url'), 0);
});

test('导出「需留意」对图形题写"图形题待复核"', () => {
  const { app } = loadApp();
  assert.strictEqual(app.attentionCellOf([{ qid: 17, visual: true, needsAttention: true, zeroReason: '' }]), '17图形题待复核');
  assert.strictEqual(app.attentionCellOf([{ qid: 17, visual: true, needsAttention: false, zeroReason: '' }]), '', '把握度够高就不进需留意');
  assert.strictEqual(app.attentionCellOf([{ qid: 18, visual: true, needsAttention: true, zeroReason: 'missing' }]), '18未识别',
    '零分来路优先于图形题标签，别把两件事混成一个词');
});

/* ============ C 片：细则生成与助手对图形题的口径 ============ */

/* ============ 三档：纯图形 / 图文混合 / 关闭 ============ */

const qMixed = { id: '18', type: 'ai', points: 8, standard: '方程式 + 装置图', visual: 'mixed', rubric: { text: '方程式 4 分，装置图 4 分' } };

test('图文混合：文字照常转录判分，图形另发原图，不提"忽略识别文字"', () => {
  const msgs = buildAiGradingMessages({
    items: [{ question: qMixed, answer: '2H₂+O₂=2H₂O', confidence: 0.9 }],
    images: [{ qid: '18', urls: ['data:image/png;base64,M1'], refUrl: '' }]
  });
  const text = msgs[1].content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  assert.ok(text.indexOf('图文混合：文字已转录') >= 0, '题头要说明这是混合题');
  assert.ok(text.indexOf('2H₂+O₂=2H₂O') >= 0, '转录的文字必须仍在消息里，否则文字部分无从给分');
  assert.ok(text.indexOf('文字部分按已转录内容判分') >= 0, '要有混合题的判分规则');
  assert.ok(text.indexOf('忽略识别文字') < 0, '混合题不能套用纯图形那句"忽略识别文字"');
});

test('纯图形：仍然要求忽略识别文字，也不提混合规则', () => {
  const msgs = buildAiGradingMessages({
    items: [{ question: qVisual, answer: '已作图', confidence: 0.9 }],
    images: [{ qid: '17', urls: ['data:image/png;base64,F1'], refUrl: '' }]
  });
  const text = msgs[1].content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  assert.ok(text.indexOf('忽略识别文字') >= 0);
  assert.ok(text.indexOf('文字部分按已转录内容判分') < 0);
});

test('追加规则的编号连续，不随档位组合跳号', () => {
  const grab = (msgs) => msgs[1].content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  const both = grab(buildAiGradingMessages({
    items: [
      { question: qVisual, answer: '已作图', confidence: 0.9 },
      { question: qMixed, answer: '写了方程式', confidence: 0.9 }
    ],
    images: [
      { qid: '17', urls: ['data:image/png;base64,F1'], refUrl: 'data:image/png;base64,R17' },
      { qid: '18', urls: ['data:image/png;base64,M1'], refUrl: '' }
    ]
  }));
  const nums = [...both.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  assert.deepStrictEqual(nums, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], '规则编号应连续：' + nums.join(','));

  const onlyOne = grab(buildAiGradingMessages({
    items: [{ question: qVisual, answer: '已作图', confidence: 0.9 }],
    images: [{ qid: '17', urls: ['data:image/png;base64,F1'], refUrl: '' }]
  }));
  const n2 = [...onlyOne.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  assert.deepStrictEqual(n2, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], '少一档时也不该留空号：' + n2.join(','));
});

test('一题多块：每块都发出去并标明第几块', () => {
  const msgs = buildAiGradingMessages({
    items: [{ question: qMixed, answer: '写了方程式', confidence: 0.9 }],
    images: [{ qid: '18', urls: ['data:image/png;base64,B1', 'data:image/png;base64,B2', 'data:image/png;base64,B3'], refUrl: '' }]
  });
  const imgs = msgs[1].content.filter((p) => p.type === 'image_url').map((p) => p.image_url.url);
  assert.strictEqual(imgs.length, 3, '三块裁图一张都不能少');
  const text = msgs[1].content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  assert.ok(text.indexOf('第 1 块，共 3 块') >= 0 && text.indexOf('第 3 块，共 3 块') >= 0, '每张图要标明块序');
  assert.ok(text.indexOf('合起来看') >= 0, '要告诉模型合并判断');
});

test('识别提示词：混合题要求逐字转录文字，纯图形题才禁止转录', () => {
  const mixed = JSON.stringify(buildRegionOcrMessages({ questions: [qMixed], regions: [{ index: 1, qid: '18' }] }));
  assert.ok(mixed.indexOf('必须逐字完整转录') >= 0, '混合题的文字要照抄');
  assert.ok(mixed.indexOf('不要把图形转录成文字') < 0, '混合题不该套用纯图形那句');
  const figure = JSON.stringify(buildRegionOcrMessages({ questions: [qVisual], regions: [{ index: 1, qid: '17' }] }));
  assert.ok(figure.indexOf('不要把图形转录成文字') >= 0);
});

test('grader：混合题与图形题都按把握度复核，提示措辞区分两档', () => {
  const run = (q, cert) => gradeSheet(
    [Object.assign({}, q, { __aiResult: { score: 4, reason: 'x', certainty: cert } })],
    [{ qid: q.id, answer: '2H₂+O₂=2H₂O', confidence: 0.9, aiCertainty: cert }],
    { confidenceThreshold: 0.75 }
  ).results[0];
  const mixed = run(qMixed, 0.3);
  assert.strictEqual(mixed.needsAttention, true);
  assert.ok(mixed.infoNotes.some((n) => n.indexOf('图文题初判把握') >= 0), '混合题要说「图文题」：' + JSON.stringify(mixed.infoNotes));
  const fig = run(qVisual, 0.3);
  assert.ok(fig.infoNotes.some((n) => n.indexOf('图形题初判把握') >= 0));
  assert.strictEqual(fig.visual, 'figure', '结果行要带上档位');
  assert.strictEqual(run(qMixed, 0.9).needsAttention, false, '把握度够高不打扰');
});

test('导出「需留意」区分图文题与图形题', () => {
  const { app } = loadApp();
  assert.strictEqual(app.attentionCellOf([{ qid: 18, visual: 'mixed', needsAttention: true }]), '18图文题待复核');
  assert.strictEqual(app.attentionCellOf([{ qid: 17, visual: 'figure', needsAttention: true }]), '17图形题待复核');
  assert.strictEqual(app.attentionCellOf([{ qid: 17, visual: true, needsAttention: true }]), '17图形题待复核',
    '历史归档里的布尔值仍按图形题处理');
});

/* ============ 助手侧：先出答案、后标档位的先后倒置 ============ */

test('助手的作图建议只接受 mixed，figure 一律丢弃', () => {
  const { normalizeVisualSuggestion } = require('../src/assistant');
  assert.deepStrictEqual(normalizeVisualSuggestion({ '16': 'mixed', '17': 'figure' }), { '16': 'mixed' },
    '纯图形会让程序忽略学生写的文字，绝不允许由模型来猜');
  assert.deepStrictEqual(normalizeVisualSuggestion({ '16': ' MIXED ' }), { '16': 'mixed' }, '大小写与空格要容错');
  assert.deepStrictEqual(normalizeVisualSuggestion({ '16': 'yes', '17': '' }), {}, '其它值不算建议');
  assert.deepStrictEqual(normalizeVisualSuggestion(null), {}, '非对象不报错');
  assert.deepStrictEqual(normalizeVisualSuggestion(['mixed']), {}, '数组不是合法输入');
});

test('助手回复解析把 visual 带进 parsed', () => {
  const { parseAssistantReply } = require('../src/assistant');
  const raw = JSON.stringify({
    reply: '已整理', parsed: { qids: ['16', '17'], materials: { 16: 'm' }, answers: { 16: 'a', 17: 'b' }, visual: { 16: 'mixed', 17: 'figure' } }
  });
  const out = parseAssistantReply(raw);
  assert.ok(out.parsed, '应解析出结构化草稿');
  assert.deepStrictEqual(out.parsed.visual, { '16': 'mixed' }, '第 17 题的 figure 建议应被丢弃');
});

test('助手提示词含作图线索判定与 visual 字段', () => {
  const { ASSISTANT_SYSTEM_PROMPT } = require('../src/assistant');
  assert.ok(ASSISTANT_SYSTEM_PROMPT.indexOf('"visual"') >= 0, '输出结构里要有 visual 字段');
  assert.ok(ASSISTANT_SYSTEM_PROMPT.indexOf('装置图') >= 0 && ASSISTANT_SYSTEM_PROMPT.indexOf('系谱图') >= 0,
    '要给出可识别的作图线索词');
  assert.ok(ASSISTANT_SYSTEM_PROMPT.indexOf('只允许填 "mixed"') >= 0, '必须限定只能建议混合档');
});

test('已标档位的题目仍会收到助手硬约束，并区分图文混合', () => {
  const { buildAssistantMessages } = require('../src/assistant');
  const msgs = buildAssistantMessages({ questions: [qMixed, qVisual], message: '出细则' });
  const hit = msgs.filter((m) => String(m.content).indexOf('图形作答题 · 硬约束') >= 0);
  assert.strictEqual(hit.length, 1);
  const body = String(hit[0].content);
  assert.ok(body.indexOf('18（图文混合）') >= 0 && body.indexOf('17（纯图形）') >= 0, '要按档位分别点名：' + body.slice(0, 120));
  assert.ok(body.indexOf('分成两组分别列分值') >= 0, '混合题必须两组分值都写');
});

test('草稿行显示「含作图?」，问号表明这只是待确认的建议', () => {
  const { app } = loadApp();
  assert.ok(app.draftRowStatus({ material: 'm', answer: 'a', rubric: 'r', visual: 'mixed' }).indexOf('含作图?') >= 0);
  assert.ok(app.draftRowStatus({ material: 'm', answer: 'a', rubric: 'r' }).indexOf('含作图') < 0, '没建议就不显示');
});

test('档位要能流进细则生成与写回，且有就地重生成的入口', () => {
  const src = loadApp().source;
  assert.ok(/visual: d\.visual \|\| \(hit && hit\.visual\) \|\| ''/.test(src),
    'assistantReferenceSource 必须把档位送进 /api/reference，否则细则仍是纯文字那套');
  assert.ok(/if \(!q\.visual && d\.visual === 'mixed'\) q\.visual = 'mixed';/.test(src),
    '写回只在老师没手动设过时采纳建议，不覆盖已选档位');
  assert.ok(src.indexOf('async function regenerateRubricForQuestion(') >= 0, '需要就地重生成的入口');
  const regen = src.slice(src.indexOf('async function regenerateRubricForQuestion(')).replace(/\r\n/g,'\n');
  const body = regen.slice(0, regen.indexOf('\n}\n') + 3);
  assert.ok(body.indexOf("visual: visualModeOfLocal(q)") >= 0, '重生成要带上当前档位');
  assert.ok(body.indexOf('only: q.id') >= 0, '只重生成该题，别顺带改别的');
  assert.ok(body.indexOf('rubricTotalMismatch') >= 0 || body.indexOf('将用新细则覆盖') >= 0, '覆盖现有细则前必须确认');
});

test('细则生成：图形题要求拆成结构要素采分点，非图形卷不追加该规则', () => {
  const withVisual = buildReferenceRubricMessages({ questions: [qVisual, qMixed, qPlain], referenceText: '17. 见答案册' });
  const text = JSON.stringify(withVisual);
  assert.ok(text.indexOf('图形作答') >= 0, '题单里要标出这是图形题');
  assert.ok(text.indexOf('可逐项核对的结构要素清单') >= 0, '必须要求拆要素给分');
  assert.ok(text.indexOf('无法拆分') >= 0, '必须禁止「画对即满分」这类表述');

  const plainOnly = buildReferenceRubricMessages({ questions: [qPlain], referenceText: '18. CO₂' });
  assert.ok(JSON.stringify(plainOnly).indexOf('结构要素清单') < 0, '没有图形题时不该追加这条规则');
});

test('助手：图形题只许列采分点，不许假装写出图形答案', () => {
  const msgs = buildAssistantMessages({ questions: [qVisual, qPlain], message: '帮我出细则' });
  const hit = msgs.filter((m) => String(m.content).indexOf('图形作答题 · 硬约束') >= 0);
  assert.strictEqual(hit.length, 1, '应注入一条图形题硬约束');
  const body = String(hit[0].content);
  assert.ok(body.indexOf('17') >= 0 && body.indexOf('18') < body.indexOf('。'), '只点名图形题：' + body.slice(0, 120));
  assert.ok(body.indexOf('图形本身需人工核对') >= 0);

  const plain = buildAssistantMessages({ questions: [qPlain], message: '帮我出细则' });
  assert.strictEqual(plain.filter((m) => String(m.content).indexOf('图形作答题') >= 0).length, 0,
    '没有图形题时不该多出这条 system 消息');
});
