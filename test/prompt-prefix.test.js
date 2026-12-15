'use strict';

/**
 * 2.5.x 前缀缓存布局回归：node test/prompt-prefix.test.js
 *  A. 两份答卷的判分请求共享前缀 ≥60%（静态前置生效，provider 前缀缓存可命中）；
 *  B. 总体说明 / 共用材料单次请求内只出现一次（旧版 ×题数 / ×小问数）；
 *  C. 输出 schema 不再要求 hit/miss（死字段移除，breakdown/deduction 保留）；
 *  D. 首个分叉点不早于「学生作答」分隔行——分隔行之前必须全静态；
 *  E. 扣分请求同布局。
 */
const assert = require('assert');
const P = require('../src/prompts.js');

const materials = { '16': '材料一：共用材料正文……', '17': '材料二：另一段材料……' };
const questions = [
  { id: '16（1）', type: 'ai', points: 8, standard: '标1', rubric: { text: '细则1' } },
  { id: '16（2）', type: 'ai', points: 6, standard: '标2', rubric: { text: '细则2' } },
  { id: '17（1）', type: 'ai', points: 8, standard: '标3', rubric: { text: '细则3' } }
];
const globalNotes = '总体说明：意思对就算对。';
const mk = (tag) => questions.map((q, i) => ({ question: q, answer: tag + '卷作答' + i + '……学生原文……', confidence: 0.9 }));
const textOf = (msgs) => msgs.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text || '[IMG]').join('\n'))).join('\n');
const lcpOf = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; };

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

t('两卷判分请求共享前缀 ≥60%（静态前置生效）', () => {
  const a = textOf(P.buildAiGradingMessages({ items: mk('A'), globalNotes, materials, subject: '历史', stage: '高中' }));
  const b = textOf(P.buildAiGradingMessages({ items: mk('B'), globalNotes, materials, subject: '历史', stage: '高中' }));
  const ratio = lcpOf(a, b) / Math.min(a.length, b.length);
  assert.ok(ratio >= 0.6, '共享前缀 ' + (ratio * 100).toFixed(1) + '% < 60%');
});

t('总体说明与共用材料单次请求只出现一次，编号引用就位', () => {
  const a = textOf(P.buildAiGradingMessages({ items: mk('A'), globalNotes, materials, subject: '历史', stage: '高中' }));
  const count = (s, sub) => s.split(sub).length - 1;
  assert.strictEqual(count(a, globalNotes), 1, '总体说明应只出现一次');
  assert.strictEqual(count(a, '材料一：共用材料正文……'), 1, '共用材料应只出现一次');
  assert.ok(a.indexOf('材料①') >= 0 && a.indexOf('见材料①') >= 0, '材料编号与引用应成对');
});

t('schema 不再要求 hit/miss，有效字段保留', () => {
  const a = textOf(P.buildAiGradingMessages({ items: mk('A'), globalNotes, materials }));
  assert.ok(a.indexOf('"hit"') < 0 && a.indexOf('"miss"') < 0, 'schema 不应再含 hit/miss');
  assert.ok(a.indexOf('"deduction": 0') >= 0 && a.indexOf('"breakdown"') >= 0, 'breakdown/deduction 保留');
});

t('分叉点不早于作答分隔行，其后无规则段', () => {
  const a = textOf(P.buildAiGradingMessages({ items: mk('A'), globalNotes, materials }));
  const b = textOf(P.buildAiGradingMessages({ items: mk('B'), globalNotes, materials }));
  const lcp = lcpOf(a, b);
  const mark = '—— 以下是本份答卷的学生作答';
  const ia = a.indexOf(mark);
  assert.ok(ia > 0, '作答分隔行应存在');
  assert.ok(lcp >= ia, '分叉点不得早于作答分隔行（静态区被动态内容切断）');
  assert.ok(a.slice(lcp).indexOf('打分规则：') < 0, '分叉后不应再出现规则段');
});

t('收尾提醒为静态文本且位于作答之后', () => {
  const a = textOf(P.buildAiGradingMessages({ items: mk('A'), globalNotes, materials }));
  const tail = '最后强调：逐题对照上面的评分细则与材料判分';
  const ia = a.indexOf(tail);
  const mark = a.indexOf('—— 以下是本份答卷的学生作答');
  assert.ok(ia > mark, '收尾提醒应在作答区之后');
});

t('扣分请求同布局：静态前置、总体说明一次、作答垫底', () => {
  const mkD = (tag, base) => questions.map((q, i) => ({ question: q, answer: tag + '卷作答' + i, baseScore: base }));
  const a = textOf(P.buildDeductionMessages({ items: mkD('A', 3), globalNotes, materials }));
  const b = textOf(P.buildDeductionMessages({ items: mkD('B', 4), globalNotes, materials }));
  const ratio = lcpOf(a, b) / Math.min(a.length, b.length);
  assert.ok(ratio >= 0.5, '扣分共享前缀 ' + (ratio * 100).toFixed(1) + '% 过低');
  assert.strictEqual(a.split(globalNotes).length - 1, 1, '总体说明只出现一次');
  assert.ok(a.indexOf('—— 以下是本份答卷的学生作答与基础分 ——') >= 0, '作答与基础分垫底');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
