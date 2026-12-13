'use strict';

/**
 * AI 分值解析链路回归（A2）：node test/ai-score-parse.test.js
 *
 * 模型回「3.5分」「得 4 分」「４」这类文本时，链路上任何一处提前 Number() 都会把它
 * 变成 NaN，最后被静默记 0 分——卷面看不出异常，教师却按 0 分统计。
 * 这里从 normalizeItems 一路打到 gradeSheet，确认原文能活着走到解析点。
 */

const test = require('node:test');
const assert = require('node:assert');
const { normalizeItems } = require('../src/pipeline');
const { gradeSheet } = require('../src/grader');

const Q = [{ id: '17', type: 'ai', points: 6, standard: '线粒体' }];

function scoreThrough(rawScore) {
  const norm = normalizeItems([{ qid: '17', answer: '写了内容', confidence: 0.95, score: rawScore }], Q);
  const it = norm.items[0];
  const graded = gradeSheet(
    [{ ...Q[0], __aiResult: { score: it.aiScore, reason: it.aiReason } }],
    [{ qid: '17', answer: '写了内容', confidence: 0.95 }],
    { confidenceThreshold: 0.75, rounding: 0.5 }
  );
  return graded.results.find((r) => r.qid === '17');
}

test('normalizeItems 保留分值原文，不提前 Number 掉', () => {
  const txt = normalizeItems([{ qid: '17', answer: 'a', confidence: 0.9, score: '3.5分' }], Q).items[0];
  assert.strictEqual(txt.aiScore, '3.5分', '文本分值必须原样带下去，否则 grader 无从解析');
  const num = normalizeItems([{ qid: '17', answer: 'a', confidence: 0.9, score: 4 }], Q).items[0];
  assert.strictEqual(num.aiScore, 4, '数字分值保持数字');
  const none = normalizeItems([{ qid: '17', answer: 'a', confidence: 0.9 }], Q).items[0];
  assert.strictEqual(none.aiScore, null, '没给分应是 null（走「AI 判分未完成」），不是 NaN');
});

test('「3.5分」一路算到卷面仍是 3.5', () => {
  const r = scoreThrough('3.5分');
  assert.strictEqual(r.score, 3.5, '实际得分：' + r.score);
  assert.notStrictEqual(r.needsAttention, true, '能解析的分值不该弹人工留意徽标');
});

test('全角与带措辞的分值同样落到数字', () => {
  assert.strictEqual(scoreThrough('４').score, 4);
  assert.strictEqual(scoreThrough('得 2 分').score, 2);
  assert.strictEqual(scoreThrough('2/6').score, 2);
});

test('超出满分的文本分值被夹到满分', () => {
  assert.strictEqual(scoreThrough('9分').score, 6);
});

test('真解析不了才记 0 分，并且必须可见', () => {
  const r = scoreThrough('看情况');
  assert.strictEqual(r.score, 0);
  assert.strictEqual(r.needsAttention, true, '不可解析要亮「有提示」徽标');
  assert.ok(r.infoNotes.some((n) => n.indexOf('无法解析') >= 0), '提示要写明原因：' + JSON.stringify(r.infoNotes));
  assert.ok(r.infoNotes.some((n) => n.indexOf('看情况') >= 0), '提示要带模型原文：' + JSON.stringify(r.infoNotes));
});
