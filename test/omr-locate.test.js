'use strict';

/**
 * 机读卡自动定位单元测试：node test/omr-locate.test.js
 * 覆盖提示词构造、坐标解析、完整度判断。
 */
const assert = require('assert');
const L = require('../src/omr-locate');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

console.log('\n[提示词构造]');
t('包含图片与题数/选项数约束', () => {
  const msgs = L.buildLocateMessages({ imageDataUrl: 'data:image/jpeg;base64,AAAA', questionCount: 15, optionCount: 4 });
  assert.strictEqual(msgs.length, 2);
  const user = msgs[1].content;
  const textPart = user.find((p) => p.type === 'text').text;
  const imgPart = user.find((p) => p.type === 'image_url');
  assert.ok(textPart.indexOf('15') >= 0);
  assert.ok(textPart.indexOf('A/B/C/D') >= 0);
  assert.ok(imgPart && imgPart.image_url.url.indexOf('data:image/') === 0);
});

t('7 选项时提示词覆盖 A—G，不再截断到 F', () => {
  const msgs = L.buildLocateMessages({ imageDataUrl: 'data:image/jpeg;base64,AAAA', questionCount: 2, optionCount: 7 });
  const textPart = msgs[1].content.find((p) => p.type === 'text').text;
  assert.ok(textPart.indexOf('A/B/C/D/E/F/G') >= 0);
  assert.ok(textPart.indexOf('共 7 个框') >= 0);
});

t('8 选项时提示词覆盖 A—H，不再截断到 G', () => {
  const msgs = L.buildLocateMessages({ imageDataUrl: 'data:image/jpeg;base64,AAAA', questionCount: 2, optionCount: 8 });
  const textPart = msgs[1].content.find((p) => p.type === 'text').text;
  assert.ok(textPart.indexOf('A/B/C/D/E/F/G/H') >= 0);
  assert.ok(textPart.indexOf('共 8 个框') >= 0);
});

t('提示词写明本块是整张卡的一块、起始题号与栏数排布', () => {
  const msgs = L.buildLocateMessages({
    imageDataUrl: 'data:image/jpeg;base64,AAAA', questionCount: 5, optionCount: 4,
    columns: 3, questionStart: 11
  });
  const textPart = msgs[1].content.find((p) => p.type === 'text').text;
  assert.ok(textPart.indexOf('整张卡可能有多块') >= 0, '要说明只定位其中一块');
  assert.ok(textPart.indexOf('本块第一题是整张卡的第 11 题') >= 0, '要带起始题号');
  assert.ok(textPart.indexOf('分 3 栏') >= 0 && textPart.indexOf('每栏约 2 题') >= 0, '要带块内栏数与每栏题数');
  assert.ok(textPart.indexOf('先左栏后右栏') >= 0, '要写明栏内顺序');
});

t('单栏时不给多栏提示，避免误导模型', () => {
  const msgs = L.buildLocateMessages({
    imageDataUrl: 'data:image/jpeg;base64,AAAA', questionCount: 6, optionCount: 4,
    columns: 1, questionStart: 1
  });
  const textPart = msgs[1].content.find((p) => p.type === 'text').text;
  assert.ok(textPart.indexOf('本块内题目从上到下纵向排列') >= 0);
  assert.ok(textPart.indexOf('分 1 栏') < 0);
});

console.log('\n[坐标解析]');
const goodJson = JSON.stringify({ boxes: [
  [[100, 100, 200, 160], [220, 100, 320, 160], [340, 100, 440, 160], [460, 100, 560, 160]],
  [[100, 200, 200, 260], [220, 200, 320, 260], [340, 200, 440, 260], [460, 200, 560, 260]]
] });

t('合法坐标解析为 0~1 采样框', () => {
  const boxes = L.parseLocatedBoxes(goodJson, 2, 4);
  assert.strictEqual(boxes.length, 2);
  assert.strictEqual(boxes[0].length, 4);
  assert.ok(Math.abs(boxes[0][0].x - 0.1) < 1e-6);
  assert.ok(Math.abs(boxes[0][0].w - 0.1) < 1e-6);
});

t('8 选项坐标按 8 列解析，H 框不丢失', () => {
  const row = [];
  for (let i = 0; i < 8; i++) row.push([i * 100 + 10, 100, i * 100 + 80, 160]);
  const boxes = L.parseLocatedBoxes(JSON.stringify({ boxes: [row] }), 1, 8);
  assert.strictEqual(boxes[0].length, 8);
  assert.ok(boxes[0][7] !== null);
  assert.strictEqual(L.coverage(boxes).total, 8);
});

t('7 选项坐标按 7 列解析，G 框不丢失', () => {
  const row = [];
  for (let i = 0; i < 7; i++) row.push([i * 100 + 10, 100, i * 100 + 80, 160]);
  const boxes = L.parseLocatedBoxes(JSON.stringify({ boxes: [row] }), 1, 7);
  assert.strictEqual(boxes[0].length, 7);
  assert.ok(boxes[0][6] !== null);
  assert.strictEqual(L.coverage(boxes).total, 7);
});

t('带代码围栏的 JSON 也能解析', () => {
  const boxes = L.parseLocatedBoxes('```json\n' + goodJson + '\n```', 2, 4);
  assert.strictEqual(boxes.length, 2);
});

t('缺失的框用 null 占位，保持维度', () => {
  const partial = JSON.stringify({ boxes: [ [[10, 10, 20, 20]] ] });
  const boxes = L.parseLocatedBoxes(partial, 2, 4);
  assert.strictEqual(boxes.length, 2);
  assert.ok(boxes[0][0] !== null);
  assert.strictEqual(boxes[0][1], null);
  assert.strictEqual(boxes[1][0], null);
});

t('反序坐标自动纠正', () => {
  const rev = JSON.stringify({ boxes: [ [[900, 800, 100, 200]] ] });
  const boxes = L.parseLocatedBoxes(rev, 1, 2);
  assert.ok(boxes[0][0].x < boxes[0][0].x + boxes[0][0].w);
  assert.ok(Math.abs(boxes[0][0].x - 0.1) < 1e-6);
});

t('完全没有可用框时抛错', () => {
  assert.throws(() => L.parseLocatedBoxes('{"boxes":[[],[],[]]}', 3, 4), /没有返回可用/);
});

console.log('\n[完整度]');
t('全部框齐全时 ratio=1', () => {
  const boxes = L.parseLocatedBoxes(goodJson, 2, 4);
  const cov = L.coverage(boxes);
  assert.strictEqual(cov.total, 8);
  assert.strictEqual(cov.valid, 8);
  assert.strictEqual(cov.ratio, 1);
});
t('部分框时 ratio 正确', () => {
  const partial = JSON.stringify({ boxes: [ [[10, 10, 20, 20]] ] });
  const boxes = L.parseLocatedBoxes(partial, 2, 4);
  const cov = L.coverage(boxes);
  assert.strictEqual(cov.valid, 1);
  assert.strictEqual(cov.total, 8);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
