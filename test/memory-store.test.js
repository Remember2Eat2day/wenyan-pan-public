'use strict';

/** 条目化长期记忆数据层单元测试：node test/memory-store.test.js */
const assert = require('assert');
const M = require('../public/memory-store.js');

let passed = 0;
let failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

console.log('\n[兼容迁移]');
t('旧两段文本迁移为两条初始记忆且不丢内容', () => {
  const m = M.normalizeMemory({ habits: '先看材料', rules: '照抄不超过20%' });
  assert.strictEqual(m.items.length, 2);
  assert.deepStrictEqual(m.items.map((x) => x.category), ['habit', 'rule']);
  assert.ok(m.items[0].text.indexOf('先看材料') >= 0);
  assert.ok(m.items[1].text.indexOf('20%') >= 0);
  assert.ok(m.habits.indexOf('先看材料') >= 0);
  assert.ok(m.rules.indexOf('评分口径') >= 0);
});

t('已有条目时不会被旧字段重复迁移', () => {
  const once = M.normalizeMemory({ habits: '旧习惯', rules: '' });
  const twice = M.normalizeMemory(once);
  assert.strictEqual(twice.items.length, 1);
});

t('非法类别回落到其他，文本超长被截断', () => {
  const m = M.normalizeMemory({ items: [{ category: 'unknown', text: 'x'.repeat(1500) }] });
  assert.strictEqual(m.items[0].category, 'other');
  assert.strictEqual(m.items[0].text.length, M.MAX_TEXT);
});

console.log('\n[新增与同步]');
t('自动归类先落入待归类，且不进入提示词', () => {
  const m = M.normalizeMemory({});
  M.addItem(m, { category: 'auto', text: '以后都按这个来' });
  assert.strictEqual(m.items[0].category, 'unclassified');
  assert.ok(M.serializeForPrompt(m).indexOf('待归类') < 0);
});

t('新增条目会同步旧字段，停用后从旧字段移除', () => {
  const m = M.normalizeMemory({});
  const item = M.addItem(m, { category: 'material', text: '照抄原文最多 20%' });
  assert.ok(m.rules.indexOf('材料题口径') >= 0);
  item.enabled = false;
  M.syncLegacy(m);
  assert.strictEqual(m.rules, '');
});

t('条目数超过上限只保留最近若干条', () => {
  const m = M.normalizeMemory({});
  for (let i = 0; i < M.MAX_ITEMS + 5; i++) M.addItem(m, { category: 'rule', text: '规则' + i });
  assert.strictEqual(m.items.length, M.MAX_ITEMS);
});

console.log('\n[助手建议]');
t('结构化建议被白名单过滤并规范化', () => {
  const list = M.normalizeSuggestions({ suggestions: [
    { action: 'add', category: 'qid', text: '小问单独建题', reason: '归类' },
    { action: 'delete', category: 'rule', text: '非法动作' },
    { action: 'disable', targetId: 'm1' }
  ] });
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[0].category, 'qid');
  assert.strictEqual(list[1].action, 'disable');
});

t('旧 habits/rules 建议格式兼容为两条新增建议', () => {
  const list = M.normalizeSuggestions({ habits: '新习惯', rules: null });
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].category, 'habit');
});

t('采纳新增建议写入对应类别', () => {
  const m = M.normalizeMemory({});
  const s = M.normalizeSuggestions({ suggestions: [{ action: 'add', category: 'material', text: '材料题先判断是否照抄' }] })[0];
  const msg = M.applySuggestion(m, s);
  assert.ok(msg.indexOf('材料题口径') >= 0);
  assert.strictEqual(m.items[0].category, 'material');
  assert.strictEqual(m.items[0].source, 'assistant');
});

t('替换建议停用旧条目并新增新条目', () => {
  const m = M.normalizeMemory({});
  const old = M.addItem(m, { category: 'rule', text: '旧口径' });
  const s = M.normalizeSuggestions({ suggestions: [
    { action: 'replace', targetId: old.id, category: 'rule', text: '新口径' }
  ] })[0];
  M.applySuggestion(m, s);
  assert.strictEqual(m.items.find((x) => x.id === old.id).enabled, false);
  assert.ok(m.items.some((x) => x.text === '新口径' && x.enabled));
});

t('停用与改类建议都只作用于目标条目', () => {
  const m = M.normalizeMemory({});
  const a = M.addItem(m, { category: 'habit', text: 'A' });
  const b = M.addItem(m, { category: 'rule', text: 'B' });
  M.applySuggestion(m, { action: 'reclassify', targetId: a.id, category: 'qid' });
  M.applySuggestion(m, { action: 'disable', targetId: b.id });
  assert.strictEqual(m.items.find((x) => x.id === a.id).category, 'qid');
  assert.strictEqual(m.items.find((x) => x.id === b.id).enabled, false);
});

t('找不到目标条目时返回空串，不产生写入', () => {
  const m = M.normalizeMemory({});
  const before = m.items.length;
  assert.strictEqual(M.applySuggestion(m, { action: 'disable', targetId: 'missing' }), '');
  assert.strictEqual(m.items.length, before);
});

console.log('\n[提示词序列化]');
t('按类别输出且跳过待归类与停用条目', () => {
  const m = M.normalizeMemory({});
  M.addItem(m, { category: 'habit', text: '习惯A' });
  M.addItem(m, { category: 'auto', text: '还没归类' });
  const off = M.addItem(m, { category: 'rule', text: '停用规则' });
  off.enabled = false;
  const out = M.serializeForPrompt(m);
  assert.ok(out.indexOf('【阅卷习惯】') >= 0);
  assert.ok(out.indexOf('习惯A') >= 0);
  assert.ok(out.indexOf('还没归类') < 0);
  assert.ok(out.indexOf('停用规则') < 0);
});

t('关键词可推断类别', () => {
  assert.strictEqual(M.inferCategory('以后小问都单独建题'), 'qid');
  assert.strictEqual(M.inferCategory('照抄原文不超过20%'), 'material');
  assert.strictEqual(M.inferCategory('每处错别字扣0.5分'), 'rule');
  assert.strictEqual(M.inferCategory('先读题目再作答'), 'habit');
});

console.log('\n[动态分类]');
t('内置分类可改名且旧记忆按 key 保留', () => {
  const m = M.normalizeMemory({ items: [{ id: 'a', category: 'habit', text: '先读设问' }] });
  const renamed = M.renameCategory(m, 'habit', '日常阅卷习惯');
  assert.ok(renamed);
  assert.strictEqual(M.categoryLabel(m, 'habit'), '日常阅卷习惯');
  assert.strictEqual(m.items[0].category, 'habit', '改名不能迁移分类 key');
  const out = M.serializeForPrompt(m);
  assert.ok(out.indexOf('【日常阅卷习惯】') >= 0);
  assert.ok(out.indexOf('【阅卷习惯】') < 0);
  assert.strictEqual(M.deleteCategory(m, 'habit').ok, false, '内置分类不可删除');
});

t('自定义分类可新增、改名、空分类可删除', () => {
  const m = M.normalizeMemory({});
  const c = M.addCategory(m, '错题归因');
  assert.ok(c && c.key.indexOf('custom_') === 0);
  assert.strictEqual(M.deleteCategory(m, c.key).ok, true, '空分类可删除');
  const c2 = M.addCategory(m, '错题归因');
  assert.ok(M.renameCategory(m, c2.key, '审题错因'));
  assert.strictEqual(M.categoryLabel(m, c2.key), '审题错因');
  assert.strictEqual(M.addCategory(m, '审题错因'), null, '重名应拒绝');
});

t('非空自定义分类拒绝删除，提示先改类', () => {
  const m = M.normalizeMemory({});
  const c = M.addCategory(m, '审题错因');
  M.addItem(m, { category: c.key, text: '错因归入审题不清' });
  const res = M.deleteCategory(m, c.key);
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, '请先改类');
  assert.strictEqual(M.categoryCount(m, c.key), 1);
});

t('分类名称可映射到 key，未知名称落到 other', () => {
  const m = M.normalizeMemory({});
  const c = M.addCategory(m, '审题错因');
  assert.strictEqual(M.categoryOf('审题错因', m), c.key);
  assert.strictEqual(M.categoryOf(c.key, m), c.key);
  assert.strictEqual(M.categoryOf('不存在的分类', m), 'other');
  assert.strictEqual(M.inferCategory('审题错因要单独记录', m), c.key);
});

t('助手按分类名称建议时写入自定义分类', () => {
  const m = M.normalizeMemory({});
  const c = M.addCategory(m, '审题错因');
  const suggestions = M.normalizeSuggestions({
    suggestions: [{ action: 'add', category: '审题错因', text: '错因归入审题不清' }]
  }, m);
  assert.strictEqual(suggestions[0].category, c.key);
  const msg = M.applySuggestion(m, suggestions[0]);
  assert.ok(msg.indexOf('审题错因') >= 0);
  assert.strictEqual(m.items[0].category, c.key);
});

t('助手不得直接写入待归类，即使分类被改名', () => {
  const m = M.normalizeMemory({});
  M.renameCategory(m, 'unclassified', '待整理');
  const suggestions = M.normalizeSuggestions({
    suggestions: [{ action: 'add', category: '待整理', text: '先放一边' }]
  }, m);
  assert.strictEqual(suggestions.length, 0);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
