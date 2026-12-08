'use strict';

/**
 * JSON 字符串内裸控制字符修复回归测试（零依赖）：node test/json-escape.test.js
 *
 * 背景：模型把思考过程写进 reason 字段且带未转义换行时，整份返回 JSON.parse 失败
 * （Bad control character in string literal），extractJson 兜底只捞到第一个内层小对象，
 * results 数组整体丢失 → 所有主观题「AI 判分未完成」→ 全卷 0 分转人工（殷子涵卷事故）。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { extractJson } = require('../src/llm');
const { gradeSheet } = require('../src/grader');

const ROOT = path.join(__dirname, '..');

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

console.log('\n[裸控制字符修复]');
t('reason 内裸换行不再导致整体解析失败', () => {
  const dirty = '{"results":[' +
    '{"qid":"16（1）","score":4,"reason":"答出两点。","uncertain":false},' +
    '{"qid":"17（1）","score":4,"reason":"概括三点。\n\n修正思考：\n点1：未命中。\n最终判定：4分。","uncertain":true}' +
    ']}';
  const parsed = extractJson(dirty);
  assert.ok(parsed, '应解析成功');
  assert.ok(Array.isArray(parsed.results), '必须拿到 results 数组，而不是内层小对象');
  assert.strictEqual(parsed.results.length, 2);
  assert.strictEqual(parsed.results[1].qid, '17（1）');
  assert.strictEqual(parsed.results[1].score, 4);
});
t('裸回车与裸制表符同样修复', () => {
  const dirty = '{"results":[{"qid":"1","score":2,"reason":"a\rb\tc"}]}';
  const parsed = extractJson(dirty);
  assert.ok(parsed && Array.isArray(parsed.results), '应解析出 results');
  assert.strictEqual(parsed.results[0].reason, 'a\rb\tc');
});
t('字符串外的合法排版换行不受影响', () => {
  const pretty = '{\n  "results": [\n    { "qid": "1", "score": 2, "reason": "ok" }\n  ]\n}';
  const parsed = extractJson(pretty);
  assert.ok(parsed && parsed.results.length === 1);
  assert.strictEqual(parsed.results[0].reason, 'ok');
});
t('已转义 \\n 的正常 JSON 不被二次转义', () => {
  const clean = '{"results":[{"qid":"1","score":2,"reason":"第一行\\n第二行"}]}';
  const parsed = extractJson(clean);
  assert.ok(parsed && parsed.results.length === 1);
  assert.strictEqual(parsed.results[0].reason, '第一行\n第二行');
});
t('字符串内已转义引号不被状态机破坏', () => {
  const clean = '{"results":[{"qid":"1","score":2,"reason":"他说\\"好\\"然后\n换行"}]}';
  const parsed = extractJson(clean);
  assert.ok(parsed && parsed.results.length === 1, '转义引号+裸换行组合应可解析');
});

console.log('\n[端到端：殷子涵卷场景]');
t('判分返回含思考文本时分数全部注入，uncertain 题仅附提示', () => {
  const qids = ['16（1）', '16（2）', '16（3）', '16（4）', '17（1）', '17（2）', '17（3）', '18'];
  const questions = qids.map((id) => ({ id, type: 'ai', points: 8, standard: '要点', rubric: { text: '按要点给分' } }));
  const items = qids.map((qid) => ({
    qid, answer: qid === '17（3）' || qid === '18' ? '' : '作答内容', confidence: 0.95
  }));
  // 模拟模型真实返回：17（1）reason 带裸换行思考文本，且返回两次（第二次为修正版）
  const dirty = '{"results":[' +
    '{"qid":"16（1）","score":4,"uncertain":false},' +
    '{"qid":"16（2）","score":8,"uncertain":false},' +
    '{"qid":"16（3）","score":4,"uncertain":false},' +
    '{"qid":"16（4）","score":2,"uncertain":false},' +
    '{"qid":"17（1）","score":6,"uncertain":false},' +
    '{"qid":"17（1）","score":4,"reason":"修正思考：\n点1未命中。\n最终判定：4分。","uncertain":true},' +
    '{"qid":"17（2）","score":0,"uncertain":false},' +
    '{"qid":"17（3）","score":0,"uncertain":false},' +
    '{"qid":"18","score":0,"uncertain":false}' +
    ']}';
  const parsed = extractJson(dirty);
  assert.ok(parsed && Array.isArray(parsed.results), 'results 必须完整解析');
  const list = parsed.results;
  // 模拟 pipeline 注入（同题号后者覆盖前者）
  for (const r of list) {
    const it = items.find((i) => i.qid === r.qid);
    if (it && r.score !== undefined) { it.aiScore = Number(r.score); it.uncertain = !!r.uncertain; }
  }
  const g = gradeSheet(questions, items, { confidenceThreshold: 0.6 });
  const byQid = Object.fromEntries(g.results.map((r) => [r.qid, r]));
  assert.strictEqual(byQid['16（1）'].score, 4);
  assert.strictEqual(byQid['16（2）'].score, 8);
  assert.strictEqual(byQid['17（1）'].score, 4, '同题号重复返回应采用后者（修正版）');
  assert.strictEqual(byQid['17（1）'].status, 'wrong', 'uncertain=true 的题照常给分判 wrong');
  assert.ok(byQid['17（1）'].infoNotes.some((n) => n.indexOf('不确定') >= 0), 'uncertain 应转为提示');
  assert.strictEqual(byQid['16（1）'].status, 'wrong', '正常给分的题状态只按分数判');
  assert.strictEqual(byQid['16（1）'].infoNotes.length, 0, '无异常情形不应有提示');
  assert.strictEqual(g.counts.review, 0, '复核计数恒为 0');
  assert.strictEqual(g.total, 4 + 8 + 4 + 2 + 4, '所有题分数均计入总分，合计 22');
});

console.log('\n[契约]');
t('extractJson 具备控制字符修复工序', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'llm.js'), 'utf8');
  assert.ok(src.indexOf('function escapeControlCharsInStrings(') >= 0, '需有裸控制字符转义函数');
  assert.ok(src.indexOf('escapeControlCharsInStrings(s)') >= 0, '归一化工序必须挂进候选修复链');
});
t('判分返回为空时日志带解析摘要', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pipeline.js'), 'utf8');
  assert.ok(src.indexOf('解析出的顶层字段') >= 0, '空列表日志需带顶层字段与原文预览');
  assert.ok(src.indexOf('parsed2.qid !== undefined ? [parsed2] : []') >= 0, '需有单对象兜底');
  assert.ok(src.indexOf('parsed3.qid !== undefined ? [parsed3] : []') >= 0, '扣分环节需有单对象兜底');
});
t('提示词禁止 reason 带换行与思考过程', () => {
  const prompts = fs.readFileSync(path.join(ROOT, 'src', 'prompts.js'), 'utf8');
  const hits = prompts.split('禁止出现换行、思考过程').length - 1 + prompts.split('禁止换行与思考过程').length - 1;
  assert.ok(hits >= 2, '判分与扣分提示词都应约束 reason 单行，实际 ' + hits + ' 处');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
