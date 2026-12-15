'use strict';
/**
 * 2.4.0 仅补判分 + 画框重叠降级（纯离线，demo 通道）。
 *  A. sheet.reuseItems → 跳过识别段：recognitionEngine='reused'、日志有「仅补判分」、
 *     抄录原文与身份原样带回，判分段照常跑（demo 判分落分）。
 *  B. 区域告警只有「重叠」→ imageIssue 保留但不再置 uncertain（不强制转复评）。
 *  C. 告警含「贴边」→ uncertain 照旧置位。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { analyzeSheet } = require('../src/pipeline.js');

const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const questions = [
  { id: '16（1）', type: 'ai', points: 6, rubric: '要点给分' },
  { id: '16（2）', type: 'ai', points: 4, rubric: '要点给分' }
];
const grading = { questions, reference: {}, globalNotes: '' };

function mkRegions(warnings) {
  return ['16（1）', '16（2）'].map((qid, i) => ({
    qid, dataUrl: IMG, x: 0.1, y: 0.1 * (i + 1), w: 0.8, h: 0.3, page: 1,
    warnings: warnings ? warnings.slice() : []
  }));
}

test('A 仅补判分：复用抄录与身份，跳过识别段，判分照常落分', async () => {
  const reuseItems = [
    { qid: '16（1）', answer: '答：要点甲。', confidence: 0.9, aiScore: null },
    { qid: '16（2）', answer: '答：要点乙。', confidence: 0.85, aiScore: null }
  ];
  const sheet = {
    id: 's1', name: '补判卷.png', columnMode: 'region', pageCount: 1,
    regions: mkRegions(),
    reuseItems,
    reuseSheet: { student_name: '张三', class_name: '2班', grade: '高三' },
    reuseRaw: '--- 区域 1（第 16（1） 题，第 1 块）---\n旧抄录原文',
    reuseRegionResults: [{ regionIndex: 1, qid: '16（1）', part: 1, partCount: 1, confidence: 0.9, answerLen: 6, note: '', failed: false, error: '' }]
  };
  const res = await analyzeSheet({ sheet, channel: { channel: 'demo' }, grading, logger: () => {} });
  assert.equal(res.recognitionEngine, 'reused', '识别引擎标记应为 reused');
  assert.ok(res.logs.some((l) => l.indexOf('仅补判分') >= 0), '日志需说明复用抄录');
  assert.equal(res.studentName, '张三', '身份沿用上一轮');
  assert.equal(res.className, '2班');
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].answer, '答：要点甲。', '作答原文不被重抄改写');
  // demo 判分应把 aiScore 填上（原来为 null）
  assert.ok(res.items.every((it) => it.aiScore !== null && it.aiScore !== undefined), '判分段照常执行并落分');
  assert.ok(String(res.raw).indexOf('旧抄录原文') >= 0, '原始框保留上一轮抄录段');
});

test('B 重叠/贴边提示彻底移除：旧负载残留文案被过滤，不提示也不转复评', async () => {
  const sheet = {
    id: 's2', name: '重叠卷.png', columnMode: 'region', pageCount: 1,
    regions: mkRegions(['手动画框已有重叠，已停止扩边，请核对', '笔迹贴边，请检查是否截断'])
  };
  const res = await analyzeSheet({ sheet, channel: { channel: 'demo' }, grading, logger: () => {} });
  assert.ok(res.items.every((it) => !it.imageIssue || !/重叠|贴边/.test(it.imageIssue)),
    'imageIssue 不得再出现这两类文案');
  assert.ok(res.items.every((it) => !it.uncertain || it.imageIssue),
    '仅因这两类旧文案不得置 uncertain（uncertain 只随真告警出现）');
});

test('C 真告警（疑似空白）：仍进 imageIssue 并触发复评', async () => {
  const sheet = {
    id: 's3', name: '空白卷.png', columnMode: 'region', pageCount: 1,
    regions: mkRegions(['疑似空白，请核对原图'])
  };
  const res = await analyzeSheet({ sheet, channel: { channel: 'demo' }, grading, logger: () => {} });
  const flagged = res.items.filter((it) => it.imageIssue && it.imageIssue.indexOf('疑似空白') >= 0);
  assert.ok(flagged.length, '真告警保留');
  assert.ok(flagged.every((it) => it.uncertain), '真告警仍走复评触发');
});
