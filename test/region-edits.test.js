'use strict';

/**
 * 2.7.x 旁批程序缝合（applyRegionEdits）单元测试：node test/region-edits.test.js
 * 铁律：insert 内容绝不丢弃——归不了位也要以【旁批?原文】留在 answer 里。
 */
const assert = require('assert');
const { applyRegionEdits } = require('../src/pipeline.js');
const P = require('../src/prompts.js');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

t('anchor 唯一命中：after 插在词后、before 插在词前', () => {
  const rs = [
    { answer: '西方古代主要加工小麦。', edits: [{ anchor: '小麦', insert: '以及后传入的大小', where: 'after' }] },
    { answer: '中国古代主要加工粟。', edits: [{ anchor: '主要', insert: '普遍', where: 'before' }] }
  ];
  const r = applyRegionEdits(rs);
  assert.equal(rs[0].answer, '西方古代主要加工小麦以及后传入的大小。');
  assert.equal(rs[1].answer, '中国古代普遍主要加工粟。');
  assert.deepEqual(r, { applied: 2, flagged: 0 });
});

t('anchor 未命中 / 多处命中 / 为空：句尾标【旁批?】并记 note，内容不丢', () => {
  const rs = [
    { answer: '答案正文', note: '', edits: [{ anchor: '不存在的词', insert: '旁批甲' }] },
    { answer: '水稻稻穗', note: '', edits: [{ anchor: '稻', insert: '旁批乙' }] },
    { answer: '正文', note: '', edits: [{ anchor: '', insert: '旁批丙' }] }
  ];
  const r = applyRegionEdits(rs);
  assert.ok(rs[0].answer.includes('【旁批?旁批甲】'), '未命中要留在正文');
  assert.ok(rs[1].answer.includes('【旁批?旁批乙】'), '多处命中视为歧义');
  assert.ok(rs[2].answer.includes('【旁批?旁批丙】'), '空 anchor 视为歧义');
  assert.ok(rs[0].note.includes('旁批未能归位'));
  assert.deepEqual(r, { applied: 0, flagged: 3 });
});

t('空 insert 忽略、无 edits 不动、edits 消费后清空', () => {
  const rs = [
    { answer: '原样', edits: [{ anchor: '原样', insert: '  ' }] },
    { answer: '无事件', edits: [] },
    { answer: '没字段' }
  ];
  const r = applyRegionEdits(rs);
  assert.equal(rs[0].answer, '原样');
  assert.deepEqual(r, { applied: 0, flagged: 0 });
  assert.deepEqual(rs[0].edits, [], '事件消费后清空，不流向下游');
});

t('同区多条事件按序缝合，日志报告数量', () => {
  const logs = [];
  const rs = [{ answer: '甲句。乙句。', note: '', edits: [
    { anchor: '甲句', insert: '补1', where: 'after' },
    { anchor: '乙句', insert: '补2', where: 'after' }
  ] }];
  const r = applyRegionEdits(rs, (m) => logs.push(m));
  assert.equal(rs[0].answer, '甲句补1。乙句补2。');
  assert.deepEqual(r, { applied: 2, flagged: 0 });
  assert.ok(logs.some((l) => l.includes('程序缝合 2 条旁批')));
});

t('抄录提示词带 edits 结构与"不要只写在 note 里"红线', () => {
  const msgs = P.buildRegionOcrMessages({
    questions: [{ id: '16（1）', points: 8 }],
    regions: [{ index: 1, qid: '16（1）', dataUrl: 'data:image/png;base64,AA' }]
  });
  const text = msgs[1].content.find((p) => p.type === 'text').text;
  assert.ok(text.includes('"edits"'), 'schema 需含 edits 字段');
  assert.ok(text.includes('不要只写在 note 里'), '需禁止只报告不抄录');
  assert.ok(text.includes('anchor 必须是 answer 中逐字存在的片段'), 'anchor 约束要写明');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
