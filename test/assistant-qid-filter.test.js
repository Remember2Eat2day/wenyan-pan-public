'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { filterParsedToQuestions, buildAssistantMessages } = require('../src/assistant.js');

test('清单外题号整条丢弃（材料/答案一并剔除）', () => {
  const out = {
    reply: '识别到题号 1、99、16（3）',
    parsed: {
      qids: ['1', '99', '16（3）'],
      materials: { '1': '题干1', '99': '题干99', '16（3）': '题干16-3' },
      answers: { '1': 'A', '99': 'B', '16（3）': 'C' }
    }
  };
  const r = filterParsedToQuestions(out, [{ id: '1' }, { id: '16（1）' }, { id: '16（2）' }]);
  assert.deepEqual(r.out.parsed.qids, ['1']);
  assert.deepEqual(Object.keys(r.out.parsed.materials), ['1']);
  assert.deepEqual(Object.keys(r.out.parsed.answers), ['1']);
  assert.deepEqual(r.dropped, ['99', '16（3）']);
  assert.match(r.out.reply, /已忽略批改区不存在的题号：99、16（3）/);
  assert.match(r.out.reply, /补充漏题请前往「试卷批改」/);
});

test('题号族归并：模型写 16② 对齐到批改区 16（2）', () => {
  const out = { reply: '', parsed: { qids: ['16②'], materials: { '16②': '材料' }, answers: {} } };
  const r = filterParsedToQuestions(out, [{ id: '16（1）' }, { id: '16（2）' }]);
  assert.deepEqual(r.out.parsed.qids, ['16（2）']);
  assert.equal(r.out.parsed.materials['16（2）'], '材料');
  assert.deepEqual(r.dropped, []);
});

test('family 放行：批改区整题 16，助手写 16（1）→ 归并到 16 并标注来源', () => {
  const out = { reply: '', parsed: { qids: ['16（1）'], materials: { '16（1）': '材料' }, answers: {} } };
  const r = filterParsedToQuestions(out, [{ id: '16' }]);
  assert.deepEqual(r.out.parsed.qids, ['16']);
  assert.equal(r.out.parsed.materials['16'], '材料');
  assert.match(r.out.parsed.qidNotes['16'], /16（1）.已归入批改区题号「16」/);
  assert.deepEqual(r.dropped, []);
});

test('family-ambiguous 拒绝：批改区 16（1）（2），助手写整题 16 → 丢弃', () => {
  const out = { reply: '', parsed: { qids: ['16'], materials: { '16': '材料' }, answers: {} } };
  const r = filterParsedToQuestions(out, [{ id: '16（1）' }, { id: '16（2）' }]);
  assert.deepEqual(r.out.parsed.qids, []);
  assert.deepEqual(r.dropped, ['16']);
});

test('题目清单为空时不限制（草稿可暂存）', () => {
  const out = { reply: 'ok', parsed: { qids: ['7'], materials: { '7': 'x' }, answers: {} } };
  const r = filterParsedToQuestions(out, []);
  assert.deepEqual(r.out.parsed.qids, ['7']);
  assert.deepEqual(r.dropped, []);
});

test('无 parsed 时原样返回', () => {
  const out = { reply: '聊天', parsed: null, memoryUpdate: null };
  const r = filterParsedToQuestions(out, [{ id: '1' }]);
  assert.equal(r.out, out);
  assert.deepEqual(r.dropped, []);
});

test('buildAssistantMessages 注入批改区题号硬约束', () => {
  const msgs = buildAssistantMessages({
    memory: {}, history: [], message: '第 16 题材料…',
    questions: [{ id: '1' }, { id: '16（1）' }]
  });
  const system = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  assert.match(system, /试卷批改区当前题号（硬约束）/);
  assert.match(system, /1、16（1）/);
  assert.match(system, /严禁生成清单外的题号/);
});
