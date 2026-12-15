'use strict';
/**
 * 2.5.x 修复回归：只跑过机读（无 AI 结果）的卷，人工判分题必须照常出现在
 * combinedResults / 人工阅卷面板，且老师给分要进统计；AI 题仍不补行（未判分另有口径）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadApp } = require('./app-sandbox');

function setup() {
  const { app } = loadApp();
  const state = vm.runInContext('state', app);
  state.grading.questions = [
    { id: '1', type: 'exact', points: 2 },
    { id: '16（1）', type: 'ai', points: 8 },
    { id: '19', type: 'manual', points: 12 }
  ];
  state.files = [{
    id: 'g1', name: '只机读.png', dataUrl: 'data:,', size: 9, status: 'done', logs: [],
    omrResult: { results: [{ qid: '1', score: 2, fullScore: 2 }], total: 2, fullScore: 2, logs: [] },
    result: null
  }];
  state.activeFileId = 'g1';
  return { app, state };
}

test('只机读卷：人工题补行可批、AI 题不补', () => {
  const { app } = setup();
  const g = app.buildAllGroups()[0];
  assert.ok(app.doneGroups().some((x) => x.id === g.id), '只机读卷应在完成队列');
  const rows = app.combinedResults(g);
  const m19 = rows.find((r) => String(r.qid) === '19');
  assert.ok(m19 && m19.manual, '19 题应补出人工行');
  assert.equal(m19.pending, true, '没给分前是待给分态');
  assert.ok(!rows.find((r) => String(r.qid) === '16（1）'), 'AI 题未判分不得造行');
  assert.ok(app.qmarkRowOf(g, '19'), '人工阅卷面板必须找得到行（原 bug：显示「没有这道题」）');
});

test('存量迁移：历史 result 的重叠/贴边提示清除，needsAttention 按剩余真提示回落', () => {
  const { app, state } = setup();
  state.files[0].result = { results: [
    { qid: '19', infoNotes: ['手动画框已有重叠，已停止扩边，请核对，笔迹贴边，请检查是否截断'], needsAttention: true, zeroReason: '' },
    { qid: '1', infoNotes: ['手动画框已有重叠，已停止扩边，请核对', '识别把握较低（0.60 < 0.75），请留意核对'], needsAttention: true }
  ] };
  assert.equal(app.stripLegacyRegionNotes(state.files), 2);
  const r0 = state.files[0].result.results[0];
  assert.deepEqual(r0.infoNotes, [], '两类旧文案整条移除');
  assert.equal(r0.needsAttention, false, '没有其它理由时留意标记回落');
  const r1 = state.files[0].result.results[1];
  assert.deepEqual(r1.infoNotes, ['识别把握较低（0.60 < 0.75），请留意核对']);
  assert.equal(r1.needsAttention, true, '还有真提示时保持留意标记');
});

test('人工给分进统计：combinedResults 与已给分计数同步', () => {
  const { app, state } = setup();
  const g = app.buildAllGroups()[0];
  const key = app.corrKeyOf(g);
  state.corrections[key] = Object.assign(state.corrections[key] || {}, {
    '19': { score: 9, status: 'manual', note: '要点齐全' }
  });
  const row = app.qmarkRowOf(g, '19');
  assert.equal(row.score, 9);
  assert.equal(row.pending, false);
  assert.equal(app.qmarkSavedCount('19'), 1);
  const sum = app.scoreSummary(app.combinedResults(g));
  assert.equal(sum.subjective.score, 9);
  assert.equal(sum.subjective.full, 12);
  assert.equal(sum.total.score, 11);
});
