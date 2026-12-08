'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { aggregate, WEAK_THRESHOLD, MIN_QUESTIONS } = require('../public/knowledge-stats.js');

const qs = [
  { id: '1', points: 5, knowledgePoints: { primary: '函数单调性', secondary: '导数应用' } },
  { id: '2', points: 5, knowledgePoints: { primary: '函数单调性', secondary: '' } },
  { id: '3', points: 2, knowledgePoints: { primary: '导数应用', secondary: '' } },
  { id: '4', points: 3, knowledgePoints: { primary: '函数单调性', secondary: '' } }
];

test('口径常量：60% 阈值 / 至少 2 题', () => {
  assert.equal(WEAK_THRESHOLD, 0.6);
  assert.equal(MIN_QUESTIONS, 2);
});

test('分值加权：函数单调性 3 题 13 分得 7 分 → 约 53.8%', () => {
  const results = [
    { qid: '1', score: 2, full: 5 },
    { qid: '2', score: 2, full: 5 },
    { qid: '4', score: 3, full: 3 }
  ];
  const out = aggregate(qs, results);
  const fn = out.find((x) => x.knowledge === '函数单调性');
  assert.equal(fn.count, 3);
  assert.equal(fn.got, 7);
  assert.equal(fn.full, 13);
  assert.equal(fn.rate, 0.538);
  assert.equal(fn.weak, true);
});

test('S1 口径：secondary 不计 got/full、不判薄弱，只关联提示', () => {
  // 题1 primary=函数单调性, secondary=导数应用；导数应用此处只作为次要出现
  const results = [{ qid: '1', score: 1, full: 5 }];
  const out = aggregate(qs, results);
  const fn = out.find((x) => x.knowledge === '函数单调性');
  const der = out.find((x) => x.knowledge === '导数应用');
  assert.equal(fn.role, 'primary');
  assert.equal(fn.got, 1); assert.equal(fn.full, 5);
  // 导数应用此时只作为 secondary 出现：got/full 为 0，不判薄弱
  assert.equal(der.role, 'secondary');
  assert.equal(der.got, 0); assert.equal(der.full, 0);
  assert.equal(der.weak, false);
  assert.ok(der.relatedQuestions.includes('1'), 'secondary 需带关联题号');
});

test('S1 单测要求：同一题 secondary 出现在两个知识点下，只有 primary 的 got/full 增加', () => {
  const questions = [
    { id: 'x', points: 4, knowledgePoints: { primary: '主A', secondary: '次B' } },
    { id: 'y', points: 4, knowledgePoints: { primary: '主A', secondary: '次C' } }
  ];
  const results = [{ qid: 'x', score: 2, full: 4 }, { qid: 'y', score: 1, full: 4 }];
  const out = aggregate(questions, results);
  const a = out.find((k) => k.knowledge === '主A');
  const b = out.find((k) => k.knowledge === '次B');
  const c = out.find((k) => k.knowledge === '次C');
  assert.equal(a.role, 'primary');
  assert.equal(a.got, 3); assert.equal(a.full, 8);   // 只有 primary 累加
  assert.equal(b.got, 0); assert.equal(b.full, 0);   // secondary 不累加
  assert.equal(c.got, 0); assert.equal(c.full, 0);
  assert.deepEqual(b.relatedQuestions, ['x']);
  assert.deepEqual(c.relatedQuestions, ['y']);
});

test('S3 阈值可覆盖：薄弱阈值 0.5 时 53.8% 不再判薄弱', () => {
  const results = [
    { qid: '1', score: 2, full: 5 },
    { qid: '2', score: 2, full: 5 },
    { qid: '4', score: 3, full: 3 }
  ];
  const out = aggregate(qs, results, { weakThreshold: 0.5 });
  const fn = out.find((x) => x.knowledge === '函数单调性');
  assert.equal(fn.rate, 0.538);
  assert.equal(fn.weak, false);
});


test('至少 2 题：单题低分标样本不足，不判薄弱', () => {
  const results = [{ qid: '1', score: 0, full: 5 }];
  const out = aggregate(qs, results);
  const fn = out.find((x) => x.knowledge === '函数单调性');
  assert.equal(fn.count, 1);
  assert.equal(fn.enough, false);
  assert.equal(fn.weak, false);
});

test('阈值边界：正好 60% 不算薄弱', () => {
  const questions = [
    { id: 'a', points: 5, knowledgePoints: { primary: 'A点', secondary: '' } },
    { id: 'b', points: 5, knowledgePoints: { primary: 'A点', secondary: '' } }
  ];
  const results = [{ qid: 'a', score: 2, full: 5 }, { qid: 'b', score: 4, full: 5 }];
  const out = aggregate(questions, results);
  assert.equal(out[0].rate, 0.6);
  assert.equal(out[0].weak, false);
});

test('空知识点/无效分数不进入统计', () => {
  const questions = [{ id: 'a', points: 5, knowledgePoints: { primary: '', secondary: '' } }];
  const out = aggregate(questions, [{ qid: 'a', score: 0, full: 5 }]);
  assert.equal(out.length, 0);
  const out2 = aggregate(qs, [{ qid: '1', score: NaN, full: 5 }]);
  assert.equal(out2.length, 0);
});
