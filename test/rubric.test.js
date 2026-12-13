'use strict';

/**
 * 评分细则（单输入框模型）与跨页合并相关单元测试：node test/rubric.test.js
 */

const assert = require('assert');
const {
  normalizeRubric,
  ensureRubric,
  emptyRubric,
  hasRubric,
  mentionsDeduction,
  baseOfQid,
  materialForQuestion,
  renderRubricText,
  rubricSummary,
  flattenLegacyRubric,
  parseRubricText
} = require('../src/rubric');
const { gradeSheet } = require('../src/grader');
const { normalizeItems, mergeDuplicateItems } = require('../src/pipeline');
const { buildAiGradingMessages, buildReferenceRubricMessages, buildRegionOcrMessages } = require('../src/prompts');

let passed = 0;
let failed = 0;

function t(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (err) {
    failed++;
    console.log('  ✗ ' + name + '\n      ' + err.message);
  }
}

console.log('\n[细则归一化：单输入框]');
t('空细则得到空文本', () => {
  assert.deepStrictEqual(normalizeRubric(undefined), { text: '' });
  assert.deepStrictEqual(emptyRubric(), { text: '' });
});
t('纯字符串细则被接受', () => {
  assert.deepStrictEqual(normalizeRubric('答出要点给 3 分'), { text: '答出要点给 3 分' });
});
t('文本细则原样保留（含换行）', () => {
  const text = '评分维度：\n  - 知识准确（4 分）\n说明：含义一致即满分';
  assert.strictEqual(normalizeRubric({ text }).text, text);
});
t('文本两端的空白被去掉', () => {
  assert.strictEqual(normalizeRubric({ text: '  \n abc \n ' }).text, 'abc');
});
t('旧结构化细则被展平成文本（不丢内容）', () => {
  const r = normalizeRubric({
    dimensions: [{ name: '知识准确', score: 4, note: '要写对' }],
    points: [{ text: '光能转化为化学能', score: 3 }],
    deductions: [{ condition: '科学性错误', score: 2 }],
    notes: '含义一致即满分'
  });
  assert.ok(r.text.includes('评分维度'));
  assert.ok(r.text.includes('知识准确（4 分）'));
  assert.ok(r.text.includes('得分点'));
  assert.ok(r.text.includes('光能转化为化学能（3 分）'));
  assert.ok(r.text.includes('扣分条件'));
  assert.ok(r.text.includes('扣 2 分'));
  assert.ok(r.text.includes('说明：含义一致即满分'));
});
t('展平时负分值的扣分记为正数', () => {
  const text = flattenLegacyRubric({ deductions: [{ condition: '错别字', score: -1 }] });
  assert.ok(text.includes('扣 1 分'));
});
t('老配置 keyPoints 并入文本', () => {
  const q = { id: 'Q1', points: 6, type: 'ai', keyPoints: ['甲', '乙'] };
  const r = ensureRubric(q);
  assert.ok(r.text.includes('得分点'));
  assert.ok(r.text.includes('甲'));
  assert.ok(r.text.includes('乙'));
});
t('ensureRubric 就地写回 { text } 结构', () => {
  const q = { id: 'Q1', rubric: { dimensions: [{ name: 'A', score: 1 }] } };
  ensureRubric(q);
  assert.deepStrictEqual(Object.keys(q.rubric), ['text']);
});
t('hasRubric / mentionsDeduction 判定正确', () => {
  assert.strictEqual(hasRubric(normalizeRubric({})), false);
  assert.strictEqual(hasRubric(normalizeRubric({ text: 'x' })), true);
  assert.strictEqual(mentionsDeduction({ text: '每错一处扣 1 分' }), true);
  assert.strictEqual(mentionsDeduction({ text: '答出要点给 3 分' }), false);
  assert.strictEqual(mentionsDeduction({ text: '' }), false);
});

console.log('\n[细则文本化]');
t('渲染包含总体说明与本题细则', () => {
  const q = { id: 'Q1', points: 8, type: 'ai', rubric: { text: '评分维度：\n  - 知识准确（4 分）' } };
  const text = renderRubricText(q, '本次统一口径');
  assert.ok(text.includes('本次阅卷总体说明'));
  assert.ok(text.includes('本次统一口径'));
  assert.ok(text.includes('本题评分细则'));
  assert.ok(text.includes('知识准确（4 分）'));
});
t('无细则时只输出总体说明', () => {
  const text = renderRubricText({ id: 'Q1', points: 4, rubric: {} }, '只写口径');
  assert.ok(text.includes('只写口径'));
  assert.ok(!text.includes('本题评分细则'));
});
t('摘要可读', () => {
  assert.strictEqual(rubricSummary({ text: '' }), '尚未填写');
  const s = rubricSummary({ text: '第一行\n第二行' });
  assert.ok(s.includes('已填写'));
  assert.ok(s.includes('2 行'));
});

console.log('\n[题干 / 材料]');
t('材料按大题主号共享：16（1）与 16（2）都继承第 16 题', () => {
  const materials = { '16': '材料一：汉代佣书业兴起。' };
  const q1 = { id: '16（1）', rubric: { text: '概括背景' } };
  const q2 = { id: '16②', rubric: { text: '概括影响' } };
  assert.strictEqual(baseOfQid('16（1）'), '16');
  assert.strictEqual(baseOfQid('16②'), '16');
  assert.strictEqual(materialForQuestion(q1, materials), '材料一：汉代佣书业兴起。');
  assert.strictEqual(materialForQuestion(q2, materials), '材料一：汉代佣书业兴起。');
});
t('完整题号的材料优先于大题共享材料', () => {
  const materials = { '16': '共享材料', '16（2）': '小题专用材料' };
  assert.strictEqual(materialForQuestion({ id: '16（2）' }, materials), '小题专用材料');
  assert.strictEqual(materialForQuestion({ id: '16（1）' }, materials), '共享材料');
});
t('renderRubricText 把材料放在评分细则之前', () => {
  const q = { id: '16（1）', rubric: { text: '得分点：写出背景' } };
  const text = renderRubricText(q, '统一口径', { '16': '材料一：汉武帝尊崇儒术。' });
  assert.ok(text.includes('统一口径'));
  assert.ok(text.includes('本题题干 / 材料'));
  assert.ok(text.includes('汉武帝尊崇儒术'));
  assert.ok(text.indexOf('本题题干 / 材料') < text.indexOf('本题评分细则'));
});
t('没有材料时不会输出材料区块', () => {
  const text = renderRubricText({ id: 'Q5', rubric: { text: '按要点给分' } }, '', {});
  assert.ok(!text.includes('本题题干 / 材料'));
});
t('AI 判分提示词包含材料与照抄/概括判断规则', () => {
  const msgs = buildAiGradingMessages({
    items: [{ question: { id: '16（1）', points: 6, standard: '', rubric: { text: '按要点给分' } }, answer: '学生答', confidence: 0.9 }],
    globalNotes: '',
    materials: { '16': '材料一：原文很长' }
  });
  const text = msgs[1].content;
  assert.ok(text.includes('材料一：原文很长'));
  assert.ok(text.includes('大量照抄原文'));
  assert.ok(text.includes('有效概括材料'));
});
t('参考答案生成提示词把材料作为细则依据', () => {
  const msgs = buildReferenceRubricMessages({
    questions: [{ id: '16（1）', points: 6, standard: '', rubric: { text: '' } }],
    referenceText: '16（1）答出背景',
    materials: { '16': '材料一：汉代佣书' }
  });
  const text = msgs[1].content;
  assert.ok(text.includes('题干 / 材料：材料一：汉代佣书'));
  assert.ok(text.includes('大量照抄原文'));
});
t('OCR 抄写提示词不携带材料，避免模型补全学生答案', () => {
  const msgs = buildRegionOcrMessages({
    questions: [{ id: '16（1）', type: 'ai', points: 6, standard: '', rubric: { text: '' } }],
    regions: [{index:1,qid:'16（1）',dataUrl:'data:image/png;base64,AAAA'}],
    globalNotes: ''
  });
  const text = JSON.stringify(msgs);
  assert.ok(!text.includes('材料一'));
  assert.ok(!text.includes('大量照抄原文'));
});

console.log('\n[细则文本解析（演示通道）]');
t('解析评分维度 / 得分点 / 扣分条件', () => {
  const parsed = parseRubricText([
    '评分维度：',
    '  - 知识准确（4 分）：需写出光能转化为化学能',
    '得分点：',
    '  - 写出光能转化为化学能（3 分）',
    '扣分条件：',
    '  - 出现科学性错误，每处扣 2 分',
    '说明：含义一致即满分'
  ].join('\n'));
  assert.strictEqual(parsed.dimensions.length, 1);
  assert.strictEqual(parsed.dimensions[0].name, '知识准确');
  assert.strictEqual(parsed.dimensions[0].score, 4);
  assert.strictEqual(parsed.dimensions[0].note, '需写出光能转化为化学能');
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].text, '写出光能转化为化学能');
  assert.strictEqual(parsed.points[0].score, 3);
  assert.strictEqual(parsed.deductions.length, 1);
  assert.strictEqual(parsed.deductions[0].score, 2);
});
t('解析空文本不报错', () => {
  const parsed = parseRubricText('');
  assert.deepStrictEqual(parsed.dimensions, []);
  assert.deepStrictEqual(parsed.points, []);
  assert.deepStrictEqual(parsed.deductions, []);
});

console.log('\n[细则参与评分]');
t('客观题柔性扣分：分数减少且说明扣分原因', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '北京', confidence: 0.95, aiDeduction: 1, aiDeductionReason: '有一处错别字' }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].score, 3);
  assert.ok(g.results[0].reason.includes('扣 1 分'));
  assert.ok(g.results[0].reason.includes('错别字'));
  assert.strictEqual(g.results[0].status, 'wrong');
});
t('扣分不会超过当前得分', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '上海', confidence: 0.95, aiDeduction: 3, aiDeductionReason: '扣分' }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].score, 0);
});
t('主观题 AI 分数与分项明细被采纳', () => {
  const g = gradeSheet(
    [{ id: 'Q5', type: 'ai', points: 8, standard: '标准' }],
    [{
      qid: 'Q5', answer: '学生作答', confidence: 0.9,
      aiScore: 5.5, aiReason: '覆盖两个要点',
      aiBreakdown: [{ name: '知识准确', score: 3, max: 4, note: '未提物质循环' }]
    }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].score, 5.5);
  assert.strictEqual(g.results[0].breakdown.length, 1);
  assert.strictEqual(g.results[0].breakdown[0].name, '知识准确');
});
t('主观题不会被"扣分条件"二次扣分', () => {
  const g = gradeSheet(
    [{ id: 'Q5', type: 'ai', points: 8, standard: '标准' }],
    [{ qid: 'Q5', answer: '作答', confidence: 0.9, aiScore: 6, aiDeduction: 2 }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].score, 6);
});

console.log('\n[跨页同一题合并]');
t('同题号的多页结果合并为一道题', () => {
  const merged = mergeDuplicateItems([
    { qid: 'Q1', answer: '上半部分', confidence: 0.9, pages: [1], merged: false },
    { qid: 'Q1', answer: '下半部分', confidence: 0.8, pages: [2], merged: false }
  ]);
  assert.strictEqual(merged.length, 1);
  assert.ok(merged[0].answer.includes('上半部分'));
  assert.ok(merged[0].answer.includes('下半部分'));
  assert.deepStrictEqual(merged[0].pages, [1, 2]);
  assert.strictEqual(merged[0].merged, true);
  assert.strictEqual(merged[0].confidence, 0.8); // 取较低把握
});
t('合并后不会重复计分，总题数不变', () => {
  const { items } = normalizeItems(
    [
      { qid: 'Q1', answer: '甲', confidence: 0.9, pages: [1] },
      { qid: 'Q1', answer: '乙', confidence: 0.9, pages: [2] },
      { qid: 'Q2', answer: '丙', confidence: 0.9, pages: [2] }
    ],
    [{ id: 'Q1' }, { id: 'Q2' }]
  );
  assert.strictEqual(items.length, 2);
  const q1 = items.find((i) => i.qid === 'Q1');
  assert.strictEqual(q1.merged, true);
  assert.deepStrictEqual(q1.pages, [1, 2]);
});
t('跨页合并后的题目仍参与打分且只计一次', () => {
  const { items } = normalizeItems(
    [
      { qid: 'Q1', answer: '北京', confidence: 0.95, pages: [1] },
      { qid: 'Q1', answer: '北京', confidence: 0.95, pages: [2] }
    ],
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }]
  );
  const g = gradeSheet([{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }], items, { confidenceThreshold: 0.75 });
  assert.strictEqual(g.results.length, 1);
  assert.strictEqual(g.total, 4);
  assert.strictEqual(g.fullScore, 4);
  assert.strictEqual(g.results[0].merged, true);
  assert.deepStrictEqual(g.results[0].pages, [1, 2]);
});
t('模型漏掉的题目仍会补齐并附「未返回」备注', () => {
  const { items } = normalizeItems([{ qid: 'Q1', answer: '甲', confidence: 0.9 }], [{ id: 'Q1' }, { id: 'Q2' }]);
  assert.strictEqual(items.length, 2);
  const q2 = items.find((i) => i.qid === 'Q2');
  assert.strictEqual(q2.confidence, 0);
  assert.ok(q2.note.includes('未返回'));
});
t('「跨页合并」这类说明性备注照常给分', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '北京', confidence: 0.95, note: '跨页合并', pages: [1, 2], merged: true }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'correct');
  assert.strictEqual(g.results[0].score, 4);
  assert.strictEqual(g.results[0].merged, true);
});
t('真实的异常备注不再拦截，转为提示并照常给分', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '北京', confidence: 0.95, note: '字迹模糊，无法辨认' }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'correct');
  assert.strictEqual(g.results[0].score, 4);
  assert.ok(g.results[0].infoNotes.some((r) => r.indexOf('AI 备注') >= 0));
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
