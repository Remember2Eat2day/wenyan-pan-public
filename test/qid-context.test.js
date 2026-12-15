'use strict';

/** 题号上下文归并单元测试：node test/qid-context.test.js */
const assert = require('assert');
const C = require('../public/qid-context.js');

let passed = 0;
let failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}
function region(qids, baseHint) {
  return { source: 1, baseHint: baseHint || '', qids: qids.map((raw) => ({ raw, score: null })) };
}
function resolve(regions) {
  return C.resolveQidEntries({ regionResults: regions });
}

console.log('\n[裸小问识别]');
t('识别括号裸小问与圈码裸小问，不把数字当大题号', () => {
  assert.strictEqual(C.isBareSubQid('（2）'), true);
  assert.strictEqual(C.isBareSubQid('(3)'), true);
  assert.strictEqual(C.isBareSubQid('②'), true);
  assert.strictEqual(C.isBareSubQid('16（2）'), false);
  assert.strictEqual(C.isBareSubQid('材料一'), false);
});

t('完整题号保留大题号与小问号', () => {
  assert.deepStrictEqual(C.parseQidOrNull('16（1）'), { base: '16', sub: '1', bareSub: false });
  assert.deepStrictEqual(C.parseQidOrNull('第17题'), { base: '17', sub: '', bareSub: false });
  assert.deepStrictEqual(C.parseQidOrNull('Q18'), { base: '18', sub: '', bareSub: false });
  assert.deepStrictEqual(C.parseQidOrNull('16②'), { base: '16', sub: '2', bareSub: false });
  assert.strictEqual(C.parseQidOrNull('材料一'), null);
});

console.log('\n[上下文归并]');
t('同一大题内的裸小问继承最近明确题号', () => {
  const out = resolve([region(['16（1）', '（2）', '（3）'])]);
  assert.deepStrictEqual(out.map((x) => x.raw), ['16（1）', '16（2）', '16（3）']);
  assert.deepStrictEqual(out.map((x) => x.sub), ['1', '2', '3']);
  assert.ok(out[1].baseSource.indexOf('继承') >= 0);
  assert.strictEqual(out[1].baseSrcRegion, 1, '继承来源区域号需可追溯');
});

t('遇到下一道明确题号后切换当前大题', () => {
  const out = resolve([region(['16（1）', '（2）', '17', '（1）'])]);
  assert.deepStrictEqual(out.map((x) => x.raw), ['16（1）', '16（2）', '17', '17（1）']);
  assert.strictEqual(out[1].base, '16');
  assert.strictEqual(out[3].base, '17');
});

t('跨区域继续继承，区域指定大题号可覆盖上下文', () => {
  const out = resolve([
    region(['16（1）']),
    region(['（2）', '（3）']),
    region(['（1）'], '17')
  ]);
  assert.deepStrictEqual(out.map((x) => x.raw), ['16（1）', '16（2）', '16（3）', '17（1）']);
  assert.ok(out[3].baseSource.indexOf('区域指定') >= 0);
});

t('没有上下文的裸小问标为待指定，不生成假题号', () => {
  const out = resolve([region(['（2）', '①'])]);
  assert.strictEqual(out.length, 2);
  assert.ok(out.every((x) => x.pending && x.base === ''));
  assert.deepStrictEqual(out.map((x) => x.sub), ['2', '1']);
});

t('裸题号重复出现时按补全后的题号去重', () => {
  const out = resolve([region(['16（1）']), region(['（2）', '（2）'])]);
  assert.deepStrictEqual(out.map((x) => x.raw), ['16（1）', '16（2）']);
});

t('同族出现小问时，裸母题只作分组不生成', () => {
  const out = resolve([region(['16', '（1）', '（2）'])]);
  assert.deepStrictEqual(out.map((x) => x.raw), ['16', '16（1）', '16（2）']);
  assert.strictEqual(out[0].isParent, true);
  assert.strictEqual(out[1].isParent, false);
});

t('区域指定与识别题号冲突时保留提示且不覆盖识别结果', () => {
  const out = resolve([region(['16（1）'], '17')]);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].raw, '16（1）');
  assert.ok(out[0].conflict.indexOf('区域指定 17') >= 0);
});

t('题干文字与非题号内容被过滤，不更新当前大题', () => {
  const out = resolve([region(['16（1）', '材料一', '共6分', '（2）'])]);
  assert.deepStrictEqual(out.map((x) => x.raw), ['16（1）', '16（2）']);
});

t('乱序裸小问按自身数字归类，不强制递增', () => {
  const out = resolve([region(['16（1）', '（3）', '（2）'])]);
  assert.deepStrictEqual(out.map((x) => x.raw), ['16（1）', '16（3）', '16（2）']);
});

t('分值原样透传，待确认题也保留模型建议值', () => {
  const regions = [{ source: 1, baseHint: '', qids: [
    { raw: '16（1）', score: 6 },
    { raw: '（2）', score: null }
  ] }];
  const out = C.resolveQidEntries({ regionResults: regions });
  assert.deepStrictEqual(out.map((x) => x.score), [6, null]);
});

t('分值连写尾巴被剥掉：（2）（7分）是裸小问，不是主号 2', () => {
  assert.deepStrictEqual(C.parseQidOrNull('（2）（7分）'), { base: '', sub: '2', bareSub: true });
  assert.deepStrictEqual(C.parseQidOrNull('(2)(7分)'), { base: '', sub: '2', bareSub: true });
  assert.deepStrictEqual(C.parseQidOrNull('16（1）（8分）'), { base: '16', sub: '1', bareSub: false });
  assert.strictEqual(C.parseQidOrNull('（7分）'), null);
});

t('跨栏漏印主号：17（1）后的「（2）（7分）」继承 17（用户实测卡面）', () => {
  const out = resolve([region(['17（1）（8分）']), region(['（2）（7分）', '18（1）（6分）', '（2）（8分）'])]);
  assert.deepStrictEqual(out.map((x) => x.raw), ['17（1）', '17（2）', '18（1）', '18（2）']);
  assert.ok(out[1].baseSource.indexOf('继承 17') >= 0);
  assert.ok(out[3].baseSource.indexOf('继承 18') >= 0);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
