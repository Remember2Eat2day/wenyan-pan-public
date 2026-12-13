'use strict';

/**
 * 逐题得分率对齐回归（A4）：node test/per-question-stats.test.js
 *
 * 统计面板的「逐题得分率」以前按数组下标把各份卷的第 qi 条结果当成同一题。
 * 单份重阅、漏识别补题、跨批合并都会让不同卷的 results 顺序或条数不同，于是 A 卷
 * 第 3 题的分数会被记到 B 卷第 4 题上——数字看着正常，讲评取舍却被带偏。
 * 现在必须先问题号建索引再查（public/app.js 的 perQuestionStats）。
 */

const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./app-sandbox');

const { app } = loadApp();
const R = (qid, score, points, extra) => Object.assign({ qid, score, points }, extra || {});
const rates = (rows) => rows.reduce((m, r) => { m[String(r.q.qid)] = r; return m; }, {});

test('两份卷题序不同，仍按题号对齐', () => {
  const groups = ['a', 'b'];
  const results = {
    a: [R('1', 4, 4), R('2', 0, 4), R('3', 2, 4)],
    b: [R('3', 4, 4), R('1', 0, 4), R('2', 2, 4)]
  };
  const rows = rates(app.perQuestionStats(groups, (g) => results[g]));
  assert.strictEqual(rows['1'].rate, 0.5, '第1题应 (4+0)/8=0.5，实得 ' + rows['1'].rate);
  assert.strictEqual(rows['2'].rate, 0.25, '第2题应 (0+2)/8=0.25，实得 ' + rows['2'].rate);
  assert.strictEqual(rows['3'].rate, 0.75, '第3题应 (2+4)/8=0.75，实得 ' + rows['3'].rate);
});

test('某份卷缺题时不计入分母，也不串到邻题', () => {
  const groups = ['a', 'b'];
  const results = {
    a: [R('1', 4, 4), R('2', 0, 4)],
    b: [R('1', 2, 4)]
  };
  const rows = rates(app.perQuestionStats(groups, (g) => results[g]));
  assert.strictEqual(rows['1'].n, 2, '第1题两份都有');
  assert.strictEqual(rows['1'].rate, 0.75, '第1题 (4+2)/8=0.75');
  assert.strictEqual(rows['2'].n, 1, '第2题只有一份有');
  assert.strictEqual(rows['2'].rate, 0, '第2题按有的那份算：0/4');
});

test('题号数字与字符串混写也能对上', () => {
  const groups = ['a', 'b'];
  const results = { a: [R(7, 3, 6)], b: [R('7', 6, 6)] };
  const rows = rates(app.perQuestionStats(groups, (g) => results[g]));
  assert.strictEqual(rows['7'].n, 2, '数字 7 与字符串 "7" 必须算同一题');
  assert.strictEqual(rows['7'].rate, 0.75, '(3+6)/12=0.75');
});

test('高失分占比与提示数按题统计', () => {
  const groups = ['a', 'b', 'c'];
  const results = {
    a: [R('1', 0, 4, { needsAttention: true })],
    b: [R('1', 1, 4)],
    c: [R('1', 4, 4)]
  };
  const rows = rates(app.perQuestionStats(groups, (g) => results[g]));
  assert.strictEqual(rows['1'].hinted, 1, '有提示份数');
  assert.strictEqual(rows['1'].lossRatio, 2 / 3, '得分率低于 40% 的有 a(0%) 与 b(25%)');
});

test('全班全对或全错标记为无区分价值', () => {
  const rows = rates(app.perQuestionStats(['a'], (g) => [R('1', 4, 4), R('2', 0, 4), R('3', 2, 4)]));
  assert.strictEqual(rows['1'].disc, true, '全对无区分价值');
  assert.strictEqual(rows['2'].disc, true, '全错无区分价值');
  assert.strictEqual(rows['3'].disc, false, '有区分度');
});

test('第一份卷缺某题时，该题不进表（骨架题序不变）', () => {
  const groups = ['a', 'b'];
  const results = { a: [R('1', 4, 4)], b: [R('1', 4, 4), R('2', 1, 4)] };
  const rows = app.perQuestionStats(groups, (g) => results[g]);
  assert.strictEqual(rows.length, 1, '以第一份卷的题序为骨架');
  assert.strictEqual(String(rows[0].q.qid), '1');
});
