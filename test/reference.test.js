'use strict';

/**
 * 参考答案生成单元测试：node test/reference.test.js
 * 覆盖：标准答案字段合并、单题原文截取、单题模式不补空行。
 */
const assert = require('assert');
const { mergeReferenceItems, demoReferenceRubric } = require('../src/reference');
const { extractReferenceForQid, buildReferenceRubricMessages } = require('../src/prompts');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

const questions = [
  { id: '16(1)', points: 5, standard: '' },
  { id: '16(2)', points: 5, standard: '' },
  { id: '17', points: 12, standard: '' }
];

console.log('\n[标准答案字段]');
t('模型返回的 standard 被保留', () => {
  const items = mergeReferenceItems([
    { qid: '16(1)', standard: '光合作用', rubric: '答出要点给分' },
    { qid: '17', standard: '维持碳氧平衡', rubric: '按点给分' }
  ], questions);
  const a = items.find((x) => x.qid === '16(1)');
  const b = items.find((x) => x.qid === '17');
  assert.strictEqual(a.standard, '光合作用');
  assert.strictEqual(b.standard, '维持碳氧平衡');
});

t('同题多小问的 standard 合并而不覆盖', () => {
  const items = mergeReferenceItems([
    { qid: '16(1)', standard: '答案一', rubric: '细则一' },
    { qid: '16(2)', standard: '答案二', rubric: '细则二' }
  ], questions);
  // 16(1) 与 16(2) 在题清单里是两个独立配置题，各自保留
  assert.strictEqual(items.find((x) => x.qid === '16(1)').standard, '答案一');
  assert.strictEqual(items.find((x) => x.qid === '16(2)').standard, '答案二');
});

t('同族小问归并到主号时 standard 用换行拼接', () => {
  const onlyParent = [{ id: '16', points: 10, standard: '' }, { id: '17', points: 12, standard: '' }];
  const items = mergeReferenceItems([
    { qid: '16(1)', standard: '答案一', rubric: '细则一' },
    { qid: '16(2)', standard: '答案二', rubric: '细则二' }
  ], onlyParent);
  const a = items.find((x) => x.qid === '16');
  assert.ok(a.standard.indexOf('答案一') >= 0 && a.standard.indexOf('答案二') >= 0);
  assert.strictEqual(a.merged, true);
});

t('缺失题补行时带出原题已有的 standard', () => {
  const withStd = [{ id: '18', points: 5, standard: '原有标准答案' }];
  const items = mergeReferenceItems([], withStd);
  assert.strictEqual(items.find((x) => x.qid === '18').standard, '原有标准答案');
});

console.log('\n[单题模式不补空行]');
t('fillMissing=false 时只为模型返回的题生成条目', () => {
  const items = mergeReferenceItems([{ qid: '16(1)', standard: 'A', rubric: 'R' }], questions, { fillMissing: false });
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].qid, '16(1)');
});
t('默认仍补齐所有题（全量生成行为不变）', () => {
  const items = mergeReferenceItems([{ qid: '16(1)', standard: 'A', rubric: 'R' }], questions);
  assert.strictEqual(items.length, questions.length);
});

console.log('\n[按题号截取原文]');
const ref = '16.（1）光能转化为化学能\n写出三个要点给满分\n16.（2）呼吸作用释放能量\n答出线粒体给分\n17. 光合作用的意义\n维持碳氧平衡';

t('截取单个小问只含该题内容', () => {
  const seg = extractReferenceForQid(ref, '16(2)');
  assert.ok(seg.indexOf('呼吸作用') >= 0);
  assert.ok(seg.indexOf('光能转化') < 0);
  assert.ok(seg.indexOf('17.') < 0);
});
t('截取主号含其下所有小问、但不含下一题', () => {
  const seg = extractReferenceForQid(ref, '16');
  assert.ok(seg.indexOf('呼吸作用') >= 0);
  assert.ok(seg.indexOf('17.') < 0);
});
t('截取最后一题正常', () => {
  const seg = extractReferenceForQid(ref, '17');
  assert.ok(seg.indexOf('碳氧平衡') >= 0);
  assert.ok(seg.indexOf('16.') < 0);
});
t('定位不到时回退全文，不丢内容', () => {
  const seg = extractReferenceForQid(ref, '99');
  assert.strictEqual(seg, ref);
});

console.log('\n[演示通道]');
t('单题演示只生成目标题且带 standard 字段', () => {
  const items = demoReferenceRubric({ questions, only: '17', materials: {} });
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].qid, '17');
  assert.ok('standard' in items[0]);
});

console.log('\n[细则提示词继承长期记忆]');
t('未传 memory 时保持原有两条消息', () => {
  const messages = buildReferenceRubricMessages({ questions, referenceText: ref });
  assert.strictEqual(messages.length, 2);
  assert.ok(messages.every((m) => m.content.indexOf('当前长期记忆') < 0));
});
t('启用中的长期记忆进入 system，停用与待归类不进入', () => {
  const memory = {
    items: [
      { id: 'm1', category: 'qid', text: '大题必须拆成小问', enabled: true },
      { id: 'm2', category: 'rule', text: '意思对即可给分', enabled: true },
      { id: 'm3', category: 'rule', text: '这是停用记忆', enabled: false },
      { id: 'm4', category: 'unclassified', text: '这是待归类记忆', enabled: true }
    ]
  };
  const messages = buildReferenceRubricMessages({ questions, referenceText: ref, memory });
  assert.strictEqual(messages.length, 3);
  const memText = messages[1].content;
  assert.strictEqual(messages[1].role, 'system');
  assert.ok(memText.indexOf('大题必须拆成小问') >= 0, '题号规则未注入');
  assert.ok(memText.indexOf('意思对即可给分') >= 0, '评分口径未注入');
  assert.ok(memText.indexOf('这是停用记忆') < 0, '停用记忆不应注入');
  assert.ok(memText.indexOf('这是待归类记忆') < 0, '待归类记忆不应注入');
});

console.log('\n[P0 回归：单题重生成不张冠李戴]');
const refSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'reference.js'), 'utf8');
t('单题模式不再挪用首条条目（rawList.slice(0,1) 已移除）', () => {
  assert.ok(refSrc.indexOf('rawList.slice(0, 1)') < 0,
    '不得再用 rawList.slice(0,1) 把别的题的细则挪给目标题');
});
t('单题模式匹配不到目标题时明确抛错提示重试', () => {
  assert.ok(refSrc.indexOf("filtered.length") >= 0 && refSrc.indexOf("if (!filtered.length)") >= 0,
    '匹配不到目标题应有显式的失败分支');
  assert.ok(/模型未返回题号/.test(refSrc), '失败信息应点名目标题号');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
