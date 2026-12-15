'use strict';

/**
 * 题号识别单元测试：node test/qid-detect.test.js
 * 覆盖视觉提示词构造、模型返回解析、去重与演示通道。
 */
const assert = require('assert');
const Q = require('../src/qid-detect');
const P = require('../src/prompts');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

console.log('\n[提示词构造]');
t('题号识别提示词只要求输出题号与明确分值 JSON', () => {
  assert.ok(P.QID_DETECT_SYSTEM_PROMPT.indexOf('题号') >= 0);
  assert.ok(P.QID_DETECT_SYSTEM_PROMPT.indexOf('分值') >= 0);
  assert.ok(P.QID_DETECT_SYSTEM_PROMPT.indexOf('不要') >= 0 || P.QID_DETECT_SYSTEM_PROMPT.indexOf('禁止') >= 0);
  const msgs = P.buildQidDetectMessages({ imageDataUrl: 'data:image/png;base64,AAAA' });
  const textPart = msgs[1].content.find((p) => p.type === 'text').text;
  assert.ok(textPart.indexOf('score') >= 0);
  assert.ok(textPart.indexOf('严禁') >= 0);
  assert.ok(textPart.indexOf('裸小问必回') >= 0, '需明确要求裸小问原样输出、不许跳过');
  assert.strictEqual(msgs.length, 2);
  assert.strictEqual(msgs[0].content, P.QID_DETECT_SYSTEM_PROMPT);
  assert.ok(Array.isArray(msgs[1].content));
  const img = msgs[1].content.find((p) => p.type === 'image_url');
  assert.ok(img && img.image_url.url.indexOf('data:image/') === 0);
});

console.log('\n[返回解析]');
t('解析字符串与对象形式，并保留原样题号', () => {
  const raw = JSON.stringify({ qids: ['16（1）', { qid: '16(2)' }, { raw: '第17题' }] });
  const list = Q.parseDetectedQids(raw);
  assert.strictEqual(list.length, 3);
  assert.strictEqual(list[0].raw, '16（1）');
  assert.strictEqual(list[1].normalized, '16(2)');
  assert.strictEqual(list[2].base, '17');
});

t('同一个规范化题号只保留一次', () => {
  const raw = JSON.stringify({ qids: ['16（1）', '16(1)', '16①', '17'] });
  const list = Q.parseDetectedQids(raw);
  assert.deepStrictEqual(list.map((x) => x.raw), ['16（1）', '17']);
});

t('带代码围栏的 JSON 也能解析', () => {
  const raw = '```json\n{"qids":["18","19"]}\n```';
  assert.strictEqual(Q.parseDetectedQids(raw).length, 2);
});

t('题干文字与空值被过滤', () => {
  const raw = JSON.stringify({ qids: ['材料', '', null, '   ', 17] });
  const list = Q.parseDetectedQids(raw);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].raw, '17');
});

t('裸小问保留原样并标记，分值说明不被当题号', () => {
  const list = Q.parseDetectedQids(JSON.stringify({ qids: ['（2）', '（2）', '②', '共6分', '6分', '分值7'] }));
  assert.deepStrictEqual(list.map((x) => x.raw), ['（2）', '（2）', '②']);
  assert.ok(list.every((x) => x.bareSub === true && x.base === ''));
});

t('「（2）（7分）」分值连写按裸小问保留，不当主号 2', () => {
  const list = Q.parseDetectedQids(JSON.stringify({ qids: ['（2）（7分）', '16（1）（8分）'] }));
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[0].bareSub, true, '剥尾后应识别为裸小问');
  assert.strictEqual(list[0].base, '');
  assert.strictEqual(list[1].bareSub, false);
  assert.strictEqual(list[1].base, '16');
});

t('非 JSON 返回得到空列表', () => {
  assert.deepStrictEqual(Q.parseDetectedQids('模型思考过程...'), []);
});

console.log('\n[分值解析]');
t('分值只接受明确数字，非法值返回 null', () => {
  assert.strictEqual(Q.parseDetectedScore('6'), 6);
  assert.strictEqual(Q.parseDetectedScore('6分'), 6);
  assert.strictEqual(Q.parseDetectedScore(null), null);
  assert.strictEqual(Q.parseDetectedScore('约6分'), null);
  assert.strictEqual(Q.parseDetectedScore(-2), null);
  assert.strictEqual(Q.parseDetectedScore(999), null);
});

t('对象形式的题号保留模型给出的分值', () => {
  const raw = JSON.stringify({ qids: [
    { qid: '16（1）', score: 6 },
    { qid: '16（2）', score: null },
    { qid: '17', score: '4分' }
  ] });
  const list = Q.parseDetectedQids(raw);
  assert.deepStrictEqual(list.map((x) => x.score), [6, null, 4]);
});

console.log('\n[演示通道]');
t('演示通道不返回结果，由前端手动补录', () => {
  const out = Q.demoDetectQids();
  assert.strictEqual(out.demo, true);
  assert.deepStrictEqual(out.qids, []);
  assert.ok(out.note.indexOf('手动') >= 0);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
