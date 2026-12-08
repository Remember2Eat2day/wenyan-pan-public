'use strict';

/**
 * JSON 逐项抢救解析（salvage）与控制字符修复补全回归测试：node test/json-salvage.test.js
 *
 * 背景：escapeControlCharsInStrings 只修裸 \n \r \t 时，字符串内裸双引号、裸反斜杠、
 * \b \f \u0001 等仍会让整份判分 JSON 非法 → 全卷 0 分转人工。
 * L2：控制字符转义补全（所有 <0x20）+ 裸反斜杠双写；
 * L3：salvageResultItems 逐项抢救——整份坏时按括号配对把每个片段单独解析，
 *     只采纳含题号字段的单题条目，从「一处坏全卷报废」降级为「一处坏只坏一题」。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { extractJson, salvageResultItems } = require('../src/llm');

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

console.log('\n[L2 控制字符与裸反斜杠修复补全]');
t('字符串内裸反斜杠双写后可整体解析', () => {
  const dirty = '{"results":[{"qid":"1","score":3,"reason":"y = kx \\ 1 正确"}]}';
  const parsed = extractJson(dirty);
  assert.ok(parsed && Array.isArray(parsed.results), '应拿到 results 数组');
  assert.strictEqual(parsed.results[0].score, 3);
});
t('字符串内 \\b \\f \\u0001 等控制字符全部转义', () => {
  const dirty = '{"results":[{"qid":"1","score":3,"reason":"a\bb\fc\u0001d"}]}';
  const parsed = extractJson(dirty);
  assert.ok(parsed && Array.isArray(parsed.results), '应拿到 results 数组');
  assert.strictEqual(parsed.results[0].reason, 'a\bb\fc\u0001d');
});
t('合法转义 \\\\ 与 \\uXXXX 不被二次处理', () => {
  const clean = '{"results":[{"qid":"1","score":3,"reason":"路径 C:\\\\tmp 与 \\u0041"}]}';
  const parsed = extractJson(clean);
  assert.ok(parsed && parsed.results.length === 1);
  assert.strictEqual(parsed.results[0].reason, '路径 C:\\tmp 与 A');
});

console.log('\n[L3 逐项抢救解析]');
t('裸双引号坏一条：其余条目全部捞回', () => {
  const dirty = '{"results":[' +
    '{"qid":"16(1)","score":4,"reason":"答出两点","uncertain":false},' +
    '{"qid":"17(2)","score":2,"reason":"学生写"我不知道"然后放弃","uncertain":false},' +
    '{"qid":"18","score":6,"reason":"完整","uncertain":false}' +
    ']}';
  assert.strictEqual(extractJson(dirty).results, undefined, '整份解析应失败（对照组）');
  const salvaged = salvageResultItems(dirty);
  assert.strictEqual(salvaged.length, 2, '应捞回 2 条好条目');
  assert.deepStrictEqual(salvaged.map((r) => r.qid), ['16(1)', '18']);
});
t('截断 JSON：完整条目全部捞回', () => {
  const truncated = '{"results":[' +
    '{"qid":"1","score":4,"reason":"ok"},' +
    '{"qid":"2","score":3,"reason":"ok"},' +
    '{"qid":"3","score":2,"reason":"被截';
  const salvaged = salvageResultItems(truncated);
  assert.strictEqual(salvaged.length, 2);
  assert.deepStrictEqual(salvaged.map((r) => r.qid), ['1', '2']);
});
t('干净 JSON：抢救结果与整份解析一致，不重复不遗漏', () => {
  const clean = '{"results":[{"qid":"1","score":4},{"qid":"2","score":3}]}';
  const salvaged = salvageResultItems(clean);
  assert.strictEqual(salvaged.length, 2);
  assert.deepStrictEqual(salvaged, extractJson(clean).results);
});
t('嵌套 breakdown 不被误收为单题条目', () => {
  const nested = '{"results":[{"qid":"1","score":4,"breakdown":[{"point":"要点1","score":2}]}]}';
  const salvaged = salvageResultItems(nested);
  assert.strictEqual(salvaged.length, 1, '只收外层含 qid 的条目');
  assert.strictEqual(salvaged[0].qid, '1');
});
t('无题号字段的对象不收', () => {
  const junk = '前面是说明文字 {"foo":"bar"} 中间 {"qid":"1","score":2} 结尾';
  const salvaged = salvageResultItems(junk);
  assert.strictEqual(salvaged.length, 1);
  assert.strictEqual(salvaged[0].qid, '1');
});
t('id / question 字段名兼容（与 normalizeItems 一致）', () => {
  const alt = '{"items":[{"id":"1","answer":"甲"},{"question":"2","answer":"乙"}]}';
  const salvaged = salvageResultItems(alt);
  assert.strictEqual(salvaged.length, 2);
});
t('同题号重复条目按内容去重，修正版保留', () => {
  const dup = '{"results":[{"qid":"1","score":2},{"qid":"1","score":4,"reason":"修正"}]}';
  const salvaged = salvageResultItems(dup);
  assert.strictEqual(salvaged.length, 2, '内容不同应都保留（后者覆盖前者由注入环节处理）');
});

console.log('\n[端到端：坏 JSON 卷只坏一题]');
t('判分注入走抢救后，仅坏条目对应题按 0 分计并附提示', () => {
  const qids = ['16(1)', '17(2)', '18'];
  const items = qids.map((qid) => ({ qid, answer: '作答', confidence: 0.95 }));
  const dirty = '{"results":[' +
    '{"qid":"16(1)","score":4,"uncertain":false},' +
    '{"qid":"17(2)","score":2,"reason":"学生写"我不知道"放弃","uncertain":false},' +
    '{"qid":"18","score":6,"uncertain":false}' +
    ']}';
  const salvaged = salvageResultItems(dirty);
  for (const r of salvaged) {
    const it = items.find((i) => i.qid === r.qid);
    if (it && r.score !== undefined) it.aiScore = Number(r.score);
  }
  const { gradeSheet } = require('../src/grader');
  const questions = qids.map((id) => ({ id, type: 'ai', points: 8, standard: '要点' }));
  const g = gradeSheet(questions, items, { confidenceThreshold: 0.6 });
  const byQid = Object.fromEntries(g.results.map((r) => [r.qid, r]));
  assert.strictEqual(byQid['16(1)'].score, 4, '好条目正常得分');
  assert.strictEqual(byQid['18'].score, 6, '好条目正常得分');
  assert.strictEqual(byQid['17(2)'].status, 'wrong', '坏条目对应题按 0 分判 wrong');
  assert.strictEqual(byQid['17(2)'].score, 0, '坏条目按 0 分计');
  assert.ok(byQid['17(2)'].infoNotes.length > 0, '坏条目应附提示');
  assert.ok(g.total >= 10, '好条目分数计入总分');
});

console.log('\n[契约]');
t('pipeline 三处挂抢救解析且日志可见', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pipeline.js'), 'utf8');
  assert.ok(src.indexOf('salvageResultItems') >= 0, '需导入 salvageResultItems');
  assert.ok(src.indexOf('已启用逐项抢救：捞回 ${salvaged.length} 条结果') >= 0, '判分环节需有抢救日志');
  assert.ok(src.indexOf('已启用逐项抢救：捞回 ${salvaged3.length} 条结果') >= 0, '扣分环节需有抢救日志');
  assert.ok(src.indexOf('识别返回 JSON 结构不完整，已启用逐项抢救') >= 0, '识别环节需有抢救日志');
});
t('抢救条目题号字段兼容注入与告警', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pipeline.js'), 'utf8');
  assert.ok(src.indexOf('r.qid !== undefined ? r.qid : (r.id !== undefined ? r.id : r.question)') >= 0, '注入处需兼容 id/question');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
