'use strict';

/**
 * 判分载荷同源性回归（A1）：node test/grading-payload-parity.test.js
 *
 * 正式批改与试判校准的 grading 段必须出自同一个 gradingSnapshot()。
 * 1.7.7 加「忽略老师红笔」时只改了批改那条，校准漏了 ignoreRedInk——而试判校准
 * 恰恰是唯一必然存在红笔的场景（老师已批过的样卷），漏了等于开关在这条路上失效。
 * 这个套件把「新增字段只能有一处出口」钉住。
 */

const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./app-sandbox');

const LS_KEY = 'answer-sheet-grader.settings.v1';

function appWith(settings) {
  const env = loadApp();
  env.store[LS_KEY] = JSON.stringify(settings);
  env.app.loadSettings();
  return env;
}

test('gradingSnapshot 含总体说明及所有判分字段', () => {
  const { app } = appWith({
    image: { ignoreRedInk: true },
    grading: { questions: [{ id: 'Q1', points: 4 }], subject: '数学', stage: '高中', confidenceThreshold: 0.6, rounding: 1, notes: 'x' }
  });
  const g = app.gradingSnapshot();
  assert.deepStrictEqual(Object.keys(g).sort(), [
    'confidenceThreshold', 'ignoreRedInk', 'materials', 'notes', 'questionChannels', 'questions', 'rounding', 'stage', 'subject',
    'rereadThreshold', 'rereadAuto'
  ].sort(), 'grading 段字段集不符：' + Object.keys(g).join(','));
  assert.strictEqual(g.rereadThreshold, 0.75, '阈值默认 0.75');
  assert.strictEqual(g.rereadAuto, true, '自动重读默认开');
});

test('ignoreRedInk 从 state.image 进快照（校准载荷的关键修复）', () => {
  const on = appWith({ image: { ignoreRedInk: true }, grading: { questions: [] } });
  assert.strictEqual(on.app.gradingSnapshot().ignoreRedInk, true, '开关打开时必须带 true');
  const off = appWith({ image: { ignoreRedInk: false }, grading: { questions: [] } });
  assert.strictEqual(off.app.gradingSnapshot().ignoreRedInk, false, '关闭时带 false，不能省略字段');
  const unset = loadApp();
  assert.strictEqual(unset.app.gradingSnapshot().ignoreRedInk, false, '没读过设置时默认关');
});

test('学段/学科/阈值/取整随快照走，未设置时给空串', () => {
  const { app } = appWith({ grading: { subject: '物理', stage: '初中', confidenceThreshold: 0.9, rounding: 0.5 } });
  const g = app.gradingSnapshot();
  assert.strictEqual(g.subject, '物理');
  assert.strictEqual(g.stage, '初中');
  assert.strictEqual(g.confidenceThreshold, 0.9);
  assert.strictEqual(g.rounding, 0.5);
  const bare = loadApp();
  const b = bare.app.gradingSnapshot();
  assert.strictEqual(b.subject, '', '未选学科应是空串而不是 undefined');
  assert.strictEqual(b.stage, '');
});

test('questionChannels 显式传入优先，空数组也算显式（不能被实时解析顶掉）', () => {
  const { app } = appWith({ grading: { questions: [{ id: 'Q1' }] } });
  assert.deepStrictEqual(app.gradingSnapshot({ questionChannels: [] }).questionChannels, [], '显式空数组必须原样带过去');
  assert.deepStrictEqual(app.gradingSnapshot({ questionChannels: [{ qid: '1', profileId: 'p1' }] }).questionChannels,
    [{ qid: '1', profileId: 'p1' }]);
  assert.ok(Array.isArray(app.gradingSnapshot().questionChannels), '不传则回落到当前设置解析出的数组');
});

test('两处 /api/analyze 载荷都走同一个出口，不允许再手抄一份', () => {
  const { source } = loadApp();
  const calls = source.match(/grading: gradingSnapshot\(/g) || [];
  assert.strictEqual(calls.length, 2, '批改与校准应各有一处 gradingSnapshot()，实测 ' + calls.length);
  const inline = source.match(/questions: (state\.grading\.questions|aiQuestions\(\)),/g) || [];
  assert.deepStrictEqual(inline, ['questions: aiQuestions(),'],
    '题目清单只能经 gradingSnapshot 的 aiQuestions() 出口进载荷（人工判分的题不进），实测 ' + JSON.stringify(inline));
  const analyze = source.match(/fetch\('\/api\/analyze'/g) || [];
  assert.strictEqual(analyze.length, 2, '/api/analyze 调用点数量变了，请同步检查载荷来源');
});
