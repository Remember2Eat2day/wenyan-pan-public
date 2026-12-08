'use strict';

/**
 * 题型归一化回归测试（零依赖）：node test/type-normalize.test.js
 * 背景：早期「识别题号生成题目」「助手草稿生成题目」写入过 type='essay'，
 * 该值不在合法集合内，导致行内判分方式按钮渲染成空文字（隐形按钮），
 * 且后端 gradeQuestion 落 default 记 0 分转人工、AI 判分与扣分环节都不收它。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { normalizeQuestionType } = require('../src/pipeline');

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

console.log('\n[题型归一化]');
t('遗留值 essay 映射为 AI 智能判分', () => {
  assert.strictEqual(normalizeQuestionType('essay'), 'ai');
});
t('合法类型原样保留', () => {
  ['exact', 'numeric', 'multi', 'keyword', 'regex', 'ai', 'manual', 'choice'].forEach((k) => {
    assert.strictEqual(normalizeQuestionType(k), k);
  });
});
t('空值与未知值回退默认 exact', () => {
  assert.strictEqual(normalizeQuestionType(''), 'exact');
  assert.strictEqual(normalizeQuestionType(undefined), 'exact');
  assert.strictEqual(normalizeQuestionType(null), 'exact');
  assert.strictEqual(normalizeQuestionType('bogus-type'), 'exact');
});

console.log('\n[服务端兜底]');
t('analyzeSheet 对传入题目做归一化', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pipeline.js'), 'utf8');
  assert.ok(src.indexOf('q.type = normalizeQuestionType(q.type);') >= 0,
    'analyzeSheet 必须对传入题目做兜底归一化');
  assert.ok(src.indexOf("LEGACY_TYPE_MAP = { essay: 'ai' }") >= 0,
    '服务端需保留 essay→ai 的遗留映射');
});

console.log('\n[前端创建路径与旧数据自愈]');
t('前端不再创建 essay 题型', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.indexOf("type: 'essay',") < 0, '前端任何创建路径都不得再写入 essay');
  const legacyCopy = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.ok(legacyCopy.indexOf("type: 'essay',") < 0, '根目录旧副本也不得残留 essay 创建路径');
});
t('loadSettings 对已保存旧题目做自愈归一化', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.indexOf("const LEGACY_TYPE_MAP = { essay: 'ai' }") >= 0,
    '前端需与服务端保持同一映射表');
  assert.ok(appJs.indexOf('q.type = normalizeQuestionType(q.type);') >= 0,
    'loadSettings 需对已保存的旧题目做自愈归一化');
});

console.log('\n[行内按钮可见性]');
t('判分方式按钮不再渲染成空文字（隐形按钮）', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.indexOf("TYPE_LABEL[q.type || 'exact'] || ''") < 0,
    '不得再用空字符串回退，避免透明按钮不可见');
  assert.ok(appJs.indexOf("TYPE_LABEL[normalizeQuestionType(q.type)] || '未设置'") >= 0,
    '未识别题型需显示占位文字');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
