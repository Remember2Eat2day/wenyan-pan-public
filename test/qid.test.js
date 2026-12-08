'use strict';

/**
 * 题号归一化 + 题号族匹配 + 跨栏合并 相关单元测试：node test/qid.test.js
 *
 * 覆盖三栏统一上传场景：
 *   - 模型把题号写成 16 / 16（1）/ 16② 时都能落到同一道题
 *   - 同一题被栏位切开时按小问归位合并，不丢字
 *   - 匹配不上的作答保留为「未归属」，绝不静默丢弃
 */

const assert = require('assert');
const { parseQid, normalizeQid, buildQidIndex, matchQid, toHalfWidth } = require('../src/qid');
const { normalizeItems, mergeDuplicateItems, mergeAnswers, splitSubparts } = require('../src/pipeline');
const { generateReferenceRubrics, demoReferenceRubric, mergeReferenceItems } = require('../src/reference');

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

async function ta(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (err) {
    failed++;
    console.log('  ✗ ' + name + '\n      ' + err.message);
  }
}

console.log('\n[题号归一化]');
t('纯数字题号', () => {
  assert.deepStrictEqual(parseQid('16'), { base: '16', sub: '', key: '16', raw: '16' });
});
t('全角括号小问号', () => {
  const p = parseQid('16（2）');
  assert.strictEqual(p.base, '16');
  assert.strictEqual(p.sub, '2');
  assert.strictEqual(p.key, '16(2)');
});
t('半角括号小问号', () => {
  assert.strictEqual(parseQid('16(2)').key, '16(2)');
});
t('圈码小问号', () => {
  assert.strictEqual(parseQid('16②').key, '16(2)');
  assert.strictEqual(parseQid('16①').key, '16(1)');
});
t('带"第…题"前缀', () => {
  assert.strictEqual(parseQid('第16题(2)').key, '16(2)');
});
t('带 Q 前缀', () => {
  assert.strictEqual(parseQid('Q16').key, '16');
});
t('全角数字转半角', () => {
  assert.strictEqual(toHalfWidth('１６'), '16');
});
t('非数字题号按原文当主号', () => {
  assert.strictEqual(parseQid('材料一').base, '材料一');
});
t('normalizeQid 归一到同一规范键', () => {
  assert.strictEqual(normalizeQid('16（1）'), normalizeQid('16(1)'));
  assert.strictEqual(normalizeQid('16②'), normalizeQid('16（2）'));
});

console.log('\n[题号族匹配]');
t('完全一致的题号走精确匹配', () => {
  const idx = buildQidIndex(['16', '17']);
  const hit = matchQid('16', idx);
  assert.strictEqual(hit.qid, '16');
  assert.strictEqual(hit.mode, 'exact');
});
t('模型写"16（2）"、配置只有"16" → 归入同族', () => {
  const idx = buildQidIndex(['16']);
  const hit = matchQid('16（2）', idx);
  assert.strictEqual(hit.qid, '16');
  assert.strictEqual(hit.mode, 'family');
});
t('模型写"16"、配置是"16（1）""16（2）" → 归同族首题并标歧义', () => {
  const idx = buildQidIndex(['16（1）', '16（2）']);
  const hit = matchQid('16', idx);
  assert.strictEqual(hit.qid, '16（1）');
  assert.strictEqual(hit.mode, 'family-ambiguous');
});
t('模型写"16（2）"、配置是"16（1）""16（2）" → 精确命中第二个', () => {
  const idx = buildQidIndex(['16（1）', '16（2）']);
  const hit = matchQid('16（2）', idx);
  assert.strictEqual(hit.qid, '16（2）');
  assert.strictEqual(hit.mode, 'exact');
});
t('主号不同不会误匹配（16 不会被当成 1）', () => {
  const idx = buildQidIndex(['1', '16']);
  assert.strictEqual(matchQid('16', idx).qid, '16');
  assert.strictEqual(matchQid('1', idx).qid, '1');
});
t('完全对不上时返回 null（交给上层保留）', () => {
  const idx = buildQidIndex(['16', '17']);
  assert.strictEqual(matchQid('99', idx), null);
});

console.log('\n[小问归位与合并]');
t('splitSubparts 按 (1)(2) 切段', () => {
  const parts = splitSubparts('(1) 甲\n(2) 乙');
  assert.strictEqual(parts.length, 2);
  assert.strictEqual(parts[0].sub, '1');
  assert.ok(/甲/.test(parts[0].text));
  assert.strictEqual(parts[1].sub, '2');
  assert.ok(/乙/.test(parts[1].text));
});
t('mergeAnswers：包含关系时不重复拼接', () => {
  const out = mergeAnswers('(1) 甲乙', '(1) 甲乙丙');
  assert.strictEqual(out.indexOf('甲乙丙') >= 0, true);
  assert.strictEqual(out.split('甲乙丙').length - 1, 1);
});
t('mergeAnswers：两段都有小问标记时按小问归位排序', () => {
  const out = mergeAnswers('(2) 乙', '(1) 甲');
  assert.ok(out.indexOf('(1)') < out.indexOf('(2)'), '应把 (1) 排在前面');
});
t('mergeAnswers：无小问标记时直接拼接', () => {
  const out = mergeAnswers('前半', '后半');
  assert.ok(out.includes('前半') && out.includes('后半'));
});

console.log('\n[识别结果规整]');
t('模型题号写法不同也能落到配置题号', () => {
  const questions = [{ id: '16', points: 10 }];
  const r = normalizeItems([
    { qid: '16', answer: '甲' },
    { qid: '16（2）', answer: '乙' }
  ], questions);
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.items[0].qid, '16');
  assert.strictEqual(r.items[0].fragments, 2);
  assert.strictEqual(r.items[0].merged, true);
  assert.ok(r.items[0].answer.includes('甲'));
  assert.ok(r.items[0].answer.includes('乙'));
});
t('匹配不上的作答进入 unassigned，不被丢弃', () => {
  const questions = [{ id: '16', points: 10 }];
  const r = normalizeItems([
    { qid: '16', answer: '甲' },
    { qid: '20', answer: '孤儿作答' }
  ], questions);
  assert.strictEqual(r.unassigned.length, 1);
  assert.strictEqual(r.unassigned[0].qid, '20');
  assert.ok(r.unassigned[0].answer.includes('孤儿作答'));
});
t('配置里模型没返回的题会被补齐并标记待复核', () => {
  const questions = [{ id: '16', points: 10 }, { id: '17', points: 5 }];
  const r = normalizeItems([{ qid: '16', answer: '甲' }], questions);
  assert.strictEqual(r.items.length, 2);
  const q17 = r.items.find((x) => x.qid === '17');
  assert.ok(q17, '第 17 题应被补齐');
  assert.strictEqual(q17.uncertain, true);
});
t('mergeDuplicateItems 记录合并段数与原始题号', () => {
  const merged = mergeDuplicateItems([
    { qid: '16', rawQid: '16', answer: '甲', confidence: 0.9, note: '', pages: [1] },
    { qid: '16', rawQid: '16（2）', answer: '乙', confidence: 0.8, note: '', pages: [2] }
  ]);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].fragments, 2);
  assert.deepStrictEqual(merged[0].sourceQids.slice().sort(), ['16', '16（2）'].sort());
  assert.deepStrictEqual(merged[0].pages, [1, 2]);
});

console.log('\n[参考答案生成]');
t('演示通道能按题清单产出细则', () => {
  const items = demoReferenceRubric({ questions: [{ id: '16', points: 10, standard: '光合作用' }] });
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].qid, '16');
  assert.ok(items[0].rubric.length > 0);
});
ta('演示通道的空题目抛出 NO_QUESTIONS', async () => {
  await assert.rejects(
    () => generateReferenceRubrics({ channel: { channel: 'demo' }, questions: [], referenceText: 'x' }),
    (e) => e.code === 'NO_QUESTIONS'
  );
});
ta('演示通道的空原文抛出 NO_REFERENCE', async () => {
  await assert.rejects(
    () => generateReferenceRubrics({ channel: { channel: 'demo' }, questions: [{ id: '1', points: 2 }], referenceText: '' }),
    (e) => e.code === 'NO_REFERENCE'
  );
});
ta('演示通道只生成指定题', async () => {
  const out = await generateReferenceRubrics({
    channel: { channel: 'demo' },
    questions: [{ id: '16', points: 10 }, { id: '17', points: 5 }],
    referenceText: '任意',
    only: '17'
  });
  assert.strictEqual(out.items.length, 1);
  assert.strictEqual(out.items[0].qid, '17');
});

console.log('\n[参考答案细则合并]');
t('16(1) 与 16(2) 合并成同一道题的细则，不丢后一条', () => {
  const questions = [{ id: '16', points: 10 }, { id: '17', points: 5 }];
  const items = mergeReferenceItems([
    { qid: '16（1）', rubric: '第一小问细则' },
    { qid: '16（2）', rubric: '第二小问细则' },
    { qid: '17', rubric: '第 17 题细则' }
  ], questions);
  assert.strictEqual(items.length, 2, '16 的两个小问应合并成一条');
  const q16 = items.find((x) => x.qid === '16');
  assert.ok(q16, '应存在题号 16');
  assert.ok(q16.rubric.includes('第一小问细则'), '不能丢掉 (1)');
  assert.ok(q16.rubric.includes('第二小问细则'), '不能丢掉 (2)');
  assert.strictEqual(q16.merged, true);
  assert.strictEqual(q16.sourceQids.length, 2);
});
t('模型题号写法不同也能归并到同一道题', () => {
  const questions = [{ id: '16', points: 10 }];
  const items = mergeReferenceItems([
    { qid: '16', rubric: 'A' },
    { qid: '16②', rubric: 'B' }
  ], questions);
  assert.strictEqual(items.length, 1);
  assert.ok(items[0].rubric.includes('A') && items[0].rubric.includes('B'));
});
t('题清单里模型没输出的题会补一条空结果', () => {
  const questions = [{ id: '16', points: 10 }, { id: '17', points: 5 }];
  const items = mergeReferenceItems([{ qid: '16', rubric: 'A' }], questions);
  assert.strictEqual(items.length, 2);
  const q17 = items.find((x) => x.qid === '17');
  assert.strictEqual(q17.qidMode, 'missing');
  assert.strictEqual(q17.rubric, '');
});
t('题号不在清单里的条目会标为 unmatched 并保留', () => {
  const questions = [{ id: '16', points: 10 }];
  const items = mergeReferenceItems([{ qid: '99', rubric: '孤儿' }], questions);
  const orphan = items.find((x) => x.qid === '99');
  assert.ok(orphan, '未匹配的条目不应被丢弃');
  assert.strictEqual(orphan.qidMode, 'unmatched');
  assert.ok(orphan.rubric.includes('孤儿'));
});

(async function run() {
  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
  process.exit(failed ? 1 : 0);
})();
