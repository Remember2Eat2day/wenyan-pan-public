'use strict';

/**
 * 判分/扣分注入题号匹配回归测试（零依赖）：node test/qid-inject.test.js
 *
 * 背景：识别阶段 items[].qid 已归一为配置写法（常为全角括号 16（1）），
 * 判分模型却常回半角 16(1)。旧代码用裸字符串相等注入，匹配失败 → aiScore 丢失
 * → gradeSheet 落「AI 判分未完成，需人工复核」，整卷主观题大面积误转人工。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { findItemByQid, logUnmatchedQids, normalizeItems } = require('../src/pipeline');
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

console.log('\n[findItemByQid 归一化匹配]');
t('半角判分题号命中全角配置题号', () => {
  const items = [{ qid: '16（1）', answer: 'x', confidence: 0.95 }];
  assert.ok(findItemByQid(items, '16(1)'), '16(1) 应命中 16（1）');
});
t('全角 / 圈码 / 带"题"字等写法漂移均可命中', () => {
  const items = [{ qid: '16（2）', answer: 'x', confidence: 0.95 }];
  ['16(2)', '16（2）', '第16题（2）', '16②'].forEach((raw) => {
    assert.ok(findItemByQid(items, raw), raw + ' 应命中 16（2）');
  });
});
t('无法匹配的题号返回 null，不误吞', () => {
  const items = [{ qid: '16（1）', answer: 'x', confidence: 0.95 }];
  assert.strictEqual(findItemByQid(items, '17(1)'), null);
  assert.strictEqual(findItemByQid(items, ''), null);
  assert.strictEqual(findItemByQid(items, undefined), null);
});

console.log('\n[端到端：真实场景复现]');
t('识别全角 + 判分半角：AI 分数注入成功，主观题不再误转复核', () => {
  const questions = ['16（1）', '16（2）', '17（1）', '18'].map((id) => ({
    id, type: 'ai', points: 6, standard: '要点', rubric: { text: '按要点给分' }
  }));
  const norm = normalizeItems([
    { qid: '16（1）', answer: '①…', confidence: 0.95 },
    { qid: '16（2）', answer: '②…', confidence: 0.95 },
    { qid: '17（1）', answer: '③…', confidence: 0.95 },
    { qid: '18', answer: '观点…', confidence: 0.95 }
  ], questions);
  // 模型判分返回：小问全部半角（真实线上样本的写法）
  const list = [
    { qid: '16(1)', score: 4, reason: 'a', uncertain: false },
    { qid: '16(2)', score: 6, reason: 'b', uncertain: false },
    { qid: '17(1)', score: 5, reason: 'c', uncertain: false },
    { qid: '18', score: 9, reason: 'd', uncertain: false }
  ];
  for (const r of list) {
    const it = findItemByQid(norm.items, r.qid);
    if (it && r.score !== undefined) { it.aiScore = Number(r.score); it.aiReason = r.reason; it.uncertain = !!r.uncertain; }
  }
  const g = gradeSheet(questions, norm.items, { confidenceThreshold: 0.6 });
  assert.strictEqual(g.counts.review, 0, '不应再有题进入待复核，实际：' + JSON.stringify(g.review.map((r) => r.qid)));
  assert.strictEqual(g.total, 4 + 6 + 5 + 6, '总分应为注入分数之和（18 题满分 6 封顶）');
});
t('旧写法（裸相等）在同场景下必然丢失注入——证明修复必要性', () => {
  const items = [{ qid: '16（1）', answer: 'x', confidence: 0.95 }];
  const legacyHit = items.find((i) => String(i.qid) === String('16(1)'));
  assert.strictEqual(legacyHit, undefined, '裸相等应匹配失败（对照组）');
  assert.ok(findItemByQid(items, '16(1)'), '归一化匹配应成功');
});

console.log('\n[注入告警]');
t('未匹配题号产生告警日志并返回列表', () => {
  const items = [{ qid: '16（1）', answer: 'x', confidence: 0.95 }];
  const logs = [];
  const missed = logUnmatchedQids(
    [{ qid: '16(1)', score: 4 }, { qid: '99(9)', score: 1 }, { qid: '', score: 0 }],
    items, '主观题判分', (m) => logs.push(m)
  );
  assert.deepStrictEqual(missed, ['99(9)']);
  assert.strictEqual(logs.length, 1);
  assert.ok(logs[0].indexOf('99(9)') >= 0 && logs[0].indexOf('分数未采纳') >= 0);
});
t('全部匹配时不产生日志', () => {
  const items = [{ qid: '16（1）', answer: 'x', confidence: 0.95 }];
  const logs = [];
  const missed = logUnmatchedQids([{ qid: '16(1)', score: 4 }], items, '主观题判分', (m) => logs.push(m));
  assert.deepStrictEqual(missed, []);
  assert.strictEqual(logs.length, 0);
});

console.log('\n[契约：注入点全部走归一化查找]');
t('pipeline.js 不再存在裸字符串相等的 items 查找', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pipeline.js'), 'utf8');
  assert.ok(src.indexOf('items.find((i) => String(i.qid) === String(') < 0,
    '注入点不得再用裸字符串相等查找');
  assert.ok(src.indexOf('logUnmatchedQids(list, items,') >= 0, '两段判分需有告警');
  assert.ok(src.indexOf('logUnmatchedQids(list3, items,') >= 0, '扣分回写需有告警');
  assert.ok(src.indexOf('logUnmatchedQids(aiResults, items,') >= 0, '单次模式需有告警');
});
t('判分与扣分提示词要求 qid 与输入逐字一致', () => {
  const prompts = fs.readFileSync(path.join(ROOT, 'src', 'prompts.js'), 'utf8');
  const hits = prompts.split('逐字一致').length - 1;
  assert.ok(hits >= 3, '判分、扣分、单次三处提示词都应要求题号逐字一致，实际 ' + hits + ' 处');
});

console.log('\n[P0 回归：族匹配兜底防丢分]');
t('模型只给主号、配置含小问时归入族内主号题', () => {
  const items = [
    { qid: '16（1）', answer: 'a', confidence: 0.9 },
    { qid: '16（2）', answer: 'b', confidence: 0.9 }
  ];
  // 只有小问配置，没有裸 16；模型回 "16" 时应族匹配兜到 16（1），而非返回 null 丢分
  const hit = findItemByQid(items, '16');
  assert.ok(hit, '主号 16 应族匹配命中同族小题');
});
t('模型给错小问号时归入同族已有小题而非丢弃', () => {
  const items = [{ qid: '16（1）', answer: 'a', confidence: 0.9 }, { qid: '16（2）', answer: 'b', confidence: 0.9 }];
  const hit = findItemByQid(items, '16(3)');
  assert.ok(hit, '16(3) 同族无此题，应兜到族内题而非返回 null');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
