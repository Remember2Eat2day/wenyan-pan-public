'use strict';

/**
 * 手写答案表识别单元测试：node test/omr-handwrite.test.js
 * 覆盖提示词构造、手写字归一化（形近/改涂/越界/空缺）、模型返回的多种写法、
 * 题号对齐、格子坐标换算，以及接口守卫。
 */
const assert = require('assert');
const H = require('../src/omr-handwrite');

const cases = [];
function t(name, fn) { cases.push([name, fn]); }

const AD = ['A', 'B', 'C', 'D'];

console.log('\n[手写字归一化]');
t('大小写、全半角、空格统一', () => {
  assert.strictEqual(H.normalizeLetter(' b ', AD).letter, 'B');
  assert.strictEqual(H.normalizeLetter('Ｂ', AD).letter, 'B');
  assert.strictEqual(H.normalizeLetter('b', AD).flag, '');
});

t('数字形近归一到合法选项并标形近', () => {
  const r = H.normalizeLetter('8', AD);
  assert.strictEqual(r.letter, 'B');
  assert.strictEqual(r.flag, '形近');
  assert.strictEqual(H.normalizeLetter('0', AD).letter, 'D');
  assert.strictEqual(H.normalizeLetter('4', AD).letter, 'A');
});

t('目标字母不属于本题选项时不硬归一，标越界', () => {
  const r = H.normalizeLetter('6', AD);        // 6→G，但选项只到 D
  assert.strictEqual(r.letter, '');
  assert.strictEqual(r.flag, '越界');
  assert.strictEqual(H.normalizeLetter('6', ['A', 'B', 'C', 'D', 'E', 'F', 'G']).letter, 'G');
});

t('同格多字母按最后写的算并标改涂', () => {
  const r = H.normalizeLetter('B D', AD);
  assert.strictEqual(r.letter, 'D');
  assert.strictEqual(r.flag, '改涂');
});

t('空内容与非字母字符', () => {
  assert.strictEqual(H.normalizeLetter('', AD).flag, '空缺');
  assert.strictEqual(H.normalizeLetter(null, AD).flag, '空缺');
  assert.strictEqual(H.normalizeLetter('？', AD).flag, '空缺');
  assert.strictEqual(H.normalizeLetter('√', AD).flag, '空缺');
  assert.strictEqual(H.normalizeLetter('F', AD).flag, '越界');
});

console.log('\n[提示词构造]');
t('带图片、真实题号区间与选项集', () => {
  const msgs = H.buildRecognizeMessages({
    imageDataUrl: 'data:image/jpeg;base64,AAAA', questionCount: 15, questionStart: 16, optionCount: 4
  });
  assert.strictEqual(msgs.length, 2);
  const text = msgs[1].content.find((p) => p.type === 'text').text;
  assert.ok(text.indexOf('16') >= 0 && text.indexOf('30') >= 0, '应写明 16—30 的真实题号');
  assert.ok(text.indexOf('A/B/C/D') >= 0);
  assert.ok(msgs[1].content.find((p) => p.type === 'image_url').image_url.url.indexOf('data:image/') === 0);
});

t('明确禁止按模型自己数的顺序、要求改涂取最后、不许猜成合法选项', () => {
  const msgs = H.buildRecognizeMessages({ imageDataUrl: 'data:image/png;base64,AA', questionCount: 5, optionCount: 4 });
  const text = msgs[1].content.find((p) => p.type === 'text').text;
  assert.ok(text.indexOf('印刷体题号') >= 0);
  assert.ok(text.indexOf('最后') >= 0);
  assert.ok(H.RECOGNIZE_SYSTEM_PROMPT.indexOf('不要为了凑成合法选项而猜') >= 0);
  assert.ok(H.RECOGNIZE_SYSTEM_PROMPT.indexOf('{ 开始') >= 0);
});

t('不使用裸引号修复（与其余识别模块同口径）', () => {
  const fs = require('fs');
  const src = fs.readFileSync(require.resolve('../src/omr-handwrite'), 'utf8');
  assert.ok(src.indexOf('repairBareQuotes') < 0, '手写识别不应启用裸引号修复');
});

console.log('\n[模型返回解析]');
t('标准写法：answers 数组带 q 与 a', () => {
  const out = H.parseRecognize('{"answers":[{"q":1,"a":"B"},{"q":2,"a":"A"},{"q":3,"a":"C"}]}',
    { questionCount: 3, questionStart: 1, optionCount: 4 });
  assert.strictEqual(out.answers.length, 3);
  assert.deepStrictEqual(out.answers.map((a) => a.letter), ['B', 'A', 'C']);
  assert.strictEqual(out.covered, 3);
});

t('题号从 16 开始也能对上真实题号', () => {
  const out = H.parseRecognize('{"answers":[{"q":16,"a":"B"},{"q":17,"a":"D"},{"q":18,"a":"A"}]}',
    { questionCount: 3, questionStart: 16, optionCount: 4 });
  assert.deepStrictEqual(out.answers.map((a) => a.qid), [16, 17, 18]);
  assert.deepStrictEqual(out.answers.map((a) => a.letter), ['B', 'D', 'A']);
});

t('模型只给顺序不给题号时按块起始补齐', () => {
  const out = H.parseRecognize('{"answers":[{"a":"B"},{"a":"C"}]}',
    { questionCount: 2, questionStart: 11, optionCount: 4 });
  assert.deepStrictEqual(out.answers.map((a) => a.qid), [11, 12]);
  assert.deepStrictEqual(out.answers.map((a) => a.letter), ['B', 'C']);
});

t('题号映射对象与连续字符串两种写法都吃', () => {
  const obj = H.parseRecognize('{"1":"B","2":"C","3":"A"}', { questionCount: 3, questionStart: 1, optionCount: 4 });
  assert.deepStrictEqual(obj.answers.map((a) => a.letter), ['B', 'C', 'A']);
  const str = H.parseRecognize('{"answers":"BCA"}', { questionCount: 3, questionStart: 1, optionCount: 4 });
  assert.deepStrictEqual(str.answers.map((a) => a.letter), ['B', 'C', 'A']);
});

t('乱序返回按题号归位，不按返回顺序', () => {
  const out = H.parseRecognize('{"answers":[{"q":3,"a":"A"},{"q":1,"a":"B"},{"q":2,"a":"C"}]}',
    { questionCount: 3, questionStart: 1, optionCount: 4 });
  assert.deepStrictEqual(out.answers.map((a) => a.letter), ['B', 'C', 'A']);
});

t('漏答与越界都保留原样并给出可核对的标记', () => {
  const out = H.parseRecognize('{"answers":[{"q":1,"a":""},{"q":2,"a":"F"},{"q":3,"a":"8"}]}',
    { questionCount: 3, questionStart: 1, optionCount: 4 });
  assert.strictEqual(out.answers[0].flag, '空缺');
  assert.strictEqual(out.answers[1].letter, '');
  assert.strictEqual(out.answers[1].flag, '越界');
  assert.strictEqual(out.answers[2].letter, 'B');
  assert.strictEqual(out.answers[2].flag, '形近');
  assert.strictEqual(out.covered, 1);
});

t('note 写明改涂时即使字母合法也标出来', () => {
  const out = H.parseRecognize('{"answers":[{"q":1,"a":"D","note":"先写 B 后划掉重写"}]}',
    { questionCount: 1, questionStart: 1, optionCount: 4 });
  assert.strictEqual(out.answers[0].letter, 'D');
  assert.strictEqual(out.answers[0].flag, '改涂');
});

t('解析不出来时全部缺位，不猜答案', () => {
  const out = H.parseRecognize('抱歉，我看不清', { questionCount: 2, questionStart: 1, optionCount: 4 });
  assert.strictEqual(out.covered, 0);
  assert.deepStrictEqual(out.answers.map((a) => a.flag), ['空缺', '空缺']);
});

console.log('\n[格子坐标]');
t('块内 0~1000 坐标换算成整页归一化坐标', () => {
  const region = { x: 0.2, y: 0.5, w: 0.6, h: 0.1 };
  const box = H.boxToPage([100, 200, 300, 600], region);
  assert.ok(Math.abs(box.x - 0.26) < 1e-9, 'x=' + box.x);
  assert.ok(Math.abs(box.y - 0.52) < 1e-9, 'y=' + box.y);
  assert.ok(Math.abs(box.w - 0.12) < 1e-9, 'w=' + box.w);
  assert.ok(Math.abs(box.h - 0.04) < 1e-9, 'h=' + box.h);
});

t('坐标反序纠正、非法坐标返回空', () => {
  const flip = H.boxToPage([300, 600, 100, 200], { x: 0, y: 0, w: 1, h: 1 });
  assert.ok(flip.x < 0.2 && flip.y < 0.3);
  assert.strictEqual(H.boxToPage([1, 2], { x: 0, y: 0, w: 1, h: 1 }), null);
  assert.strictEqual(H.boxToPage([1, 2, 3, 4], null), null);
});

t('没给 box 时保留为空，不影响答案', () => {
  const out = H.parseRecognize('{"answers":[{"q":1,"a":"B","box":[0,0,500,500]},{"q":2,"a":"C"}]}',
    { questionCount: 2, questionStart: 1, optionCount: 4, region: { x: 0, y: 0, w: 1, h: 1 } });
  assert.ok(out.answers[0].box, '有 box 时应换算出来');
  assert.strictEqual(out.answers[0].box.w, 0.5);
  assert.strictEqual(out.answers[1].box, null);
  assert.strictEqual(out.answers[1].letter, 'C');
});

console.log('\n[接口守卫]');
t('非自定义接口与无图片分别报 CONFIG_MISSING / NO_IMAGE', async () => {
  let code = '';
  try { await H.recognizeHandTable({ channel: { channel: 'demo' }, imageDataUrl: 'data:image/png;base64,AA' }); }
  catch (e) { code = e.code; }
  assert.strictEqual(code, 'CONFIG_MISSING');
  try { await H.recognizeHandTable({ channel: { channel: 'custom' }, imageDataUrl: '' }); }
  catch (e) { code = e.code; }
  assert.strictEqual(code, 'NO_IMAGE');
});

t('一个字母都没认到时报 BAD_RESPONSE，交给上层保留原成绩', async () => {
  const llm = require('../src/llm');
  const origin = llm.callChat;
  llm.callChat = async () => ({ content: '{"answers":[{"q":1,"a":""},{"q":2,"a":""}]}' });
  let code = '';
  try {
    await H.recognizeHandTable({ channel: { channel: 'custom' }, imageDataUrl: 'data:image/png;base64,AA', questionCount: 2 });
  } catch (e) { code = e.code; }
  llm.callChat = origin;
  assert.strictEqual(code, 'BAD_RESPONSE');
});

(async () => {
  let passed = 0, failed = 0;
  for (const [name, fn] of cases) {
    try { await fn(); passed++; console.log('  ✓ ' + name); }
    catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
  }
  console.log('\n手写答案表识别：通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed ? 1 : 0);
})();
