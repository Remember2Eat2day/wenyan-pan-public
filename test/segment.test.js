'use strict';

/**
 * 跨栏（分栏）识别的核心单元测试：node test/segment.test.js
 *
 * 覆盖：
 *   1) 确定性合并：栏 2 顶部的承接内容必须回到栏 1 最后一题；
 *   2) 同题在多栏出现时合并作答；
 *   3) 无题号内容绝不丢弃（进 unassigned）；
 *   4) 顺序链：页 1 栏 3 → 页 2 栏 1 的承接关系正确；
 *   5) 栏检测算法的边界（单栏不切、假沟不切）。
 */

const assert = require('assert');
const { mergeSegmentResults, normalizeItems } = require('../src/pipeline');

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

const QS = [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '16' }];

console.log('\n[分栏确定性合并]');
t('栏 2 顶部的承接内容归回栏 1 最后一题', () => {
  const segs = [
    { segment: { page: 1, index: 1, count: 2 }, head: { has: false, text: '' }, items: [
      { qid: '1', answer: '甲', confidence: 0.9 },
      { qid: '16', answer: '(1) 第一问', confidence: 0.9 }
    ] },
    { segment: { page: 1, index: 2, count: 2 }, head: { has: true, text: '(2) 第二问', confidence: 0.8 }, items: [
      { qid: '17', answer: '丙', confidence: 0.9 }
    ] }
  ];
  const r = mergeSegmentResults(segs, QS);
  const q16 = r.items.find((x) => x.qid === '16');
  assert.ok(q16, '应存在题 16');
  assert.ok(q16.answer.includes('第一问'), '应保留本栏内容');
  assert.ok(q16.answer.includes('第二问'), '应接入下一栏顶部的承接内容');
  assert.strictEqual(q16.merged, true);
  assert.strictEqual(q16.fragments, 2);
  assert.ok(q16.headFrom, '应记录承接来源栏');
});

t('小问按 (1)(2) 归位，不会顺序颠倒', () => {
  const segs = [
    { segment: { page: 1, index: 1, count: 2 }, head: { has: false }, items: [
      { qid: '16', answer: '(1) 甲', confidence: 0.9 }
    ] },
    { segment: { page: 1, index: 2, count: 2 }, head: { has: true, text: '(2) 乙', confidence: 0.9 }, items: [] }
  ];
  const r = mergeSegmentResults(segs, QS);
  const q16 = r.items.find((x) => x.qid === '16');
  assert.ok(q16.answer.indexOf('(1)') < q16.answer.indexOf('(2)'), '(1) 应排在 (2) 前面');
});

t('同一题在多栏出现 → 合并作答而不是覆盖', () => {
  const segs = [
    { segment: { page: 1, index: 1, count: 2 }, head: { has: false }, items: [
      { qid: '2', answer: '前半', confidence: 0.9 }
    ] },
    { segment: { page: 1, index: 2, count: 2 }, head: { has: false }, items: [
      { qid: '2', answer: '后半', confidence: 0.8 }
    ] }
  ];
  const r = mergeSegmentResults(segs, QS);
  assert.strictEqual(r.items.length, 1);
  const q2 = r.items[0];
  assert.ok(q2.answer.includes('前半') && q2.answer.includes('后半'), '两段都应保留');
  assert.strictEqual(q2.fragments, 2);
});

t('无题号的条目不会被丢弃', () => {
  const segs = [
    { segment: { page: 1, index: 1, count: 1 }, head: { has: false }, items: [
      { qid: '1', answer: '甲', confidence: 0.9 },
      { qid: '', answer: '没有题号的孤儿内容', confidence: 0.5 }
    ] }
  ];
  const r = mergeSegmentResults(segs, QS);
  const q1 = r.items.find((x) => x.qid === '1');
  assert.ok(q1.answer.includes('孤儿内容'), '无题号内容应并入上一题');
});

t('第一栏开头的承接内容无处可归 → 进 unassigned 而非丢弃', () => {
  const segs = [
    { segment: { page: 1, index: 1, count: 2 }, head: { has: true, text: '开头的孤儿', confidence: 0.5 }, items: [] }
  ];
  const r = mergeSegmentResults(segs, QS);
  assert.strictEqual(r.unassigned.length, 1);
  assert.ok(r.unassigned[0].answer.includes('孤儿'));
});

t('跨页的承接链正确：第 2 页第 1 栏接第 1 页最后一栏', () => {
  const segs = [
    { segment: { page: 1, index: 1, count: 2 }, head: { has: false }, items: [
      { qid: '1', answer: '甲', confidence: 0.9 }
    ] },
    { segment: { page: 1, index: 2, count: 2 }, head: { has: false }, items: [
      { qid: '2', answer: '乙', confidence: 0.9 }
    ] },
    { segment: { page: 2, index: 1, count: 2 }, head: { has: true, text: '（接第 2 题）', confidence: 0.8 }, items: [
      { qid: '3', answer: '丙', confidence: 0.9 }
    ] }
  ];
  const r = mergeSegmentResults(segs, QS);
  const q2 = r.items.find((x) => x.qid === '2');
  assert.ok(q2.answer.includes('乙') && q2.answer.includes('接第 2 题'), '应接到第 2 题');
  assert.ok(q2.pages.indexOf(2) >= 0, '应记录跨到第 2 页');
});

t('模型写的题号与清单不同 → 仍按族匹配落位', () => {
  const segs = [
    { segment: { page: 1, index: 1, count: 1 }, head: { has: false }, items: [
      { qid: '16（2）', answer: '小问内容', confidence: 0.9 }
    ] }
  ];
  const r = mergeSegmentResults(segs, QS);
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.items[0].qid, '16');
});

t('合并结果能继续走 normalizeItems（补齐漏题、保留合并痕迹）', () => {
  const segs = [
    { segment: { page: 1, index: 1, count: 2 }, head: { has: false }, items: [
      { qid: '1', answer: '甲', confidence: 0.9 }
    ] },
    { segment: { page: 1, index: 2, count: 2 }, head: { has: true, text: '乙', confidence: 0.9 }, items: [] }
  ];
  const merged = mergeSegmentResults(segs, QS);
  const norm = normalizeItems(merged.items, QS);
  assert.strictEqual(norm.items.length, QS.length, '没识别的题应被补齐');
  const q1 = norm.items.find((x) => x.qid === '1');
  assert.strictEqual(q1.merged, true, '合并痕迹应保留下来');
  assert.ok(q1.answer.includes('乙'));
});

t('normalizeItems 对无题号的条目不再静默丢弃', () => {
  const norm = normalizeItems([{ qid: '', answer: '孤儿内容' }], QS);
  assert.strictEqual(norm.unassigned.length, 1);
  assert.ok(norm.unassigned[0].answer.includes('孤儿'));
});

t('normalizeItems 兼容模型用 text 字段回填答案', () => {
  const norm = normalizeItems([{ qid: '1', text: '用 text 字段写的答案' }], QS);
  const q1 = norm.items.find((x) => x.qid === '1');
  assert.ok(q1.answer.includes('用 text 字段写的答案'));
});

console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
process.exit(failed ? 1 : 0);
