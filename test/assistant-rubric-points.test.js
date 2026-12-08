'use strict';

/**
 * 助手细则草稿「分值基准」回归测试（零依赖）：node test/assistant-rubric-points.test.js
 *
 * 背景（2026-11-27 修复）：「生成细则草稿」按钮复用 /api/reference，但桥接函数
 * assistantReferenceSource() 曾把所有题的 points 硬编码为 2，提示词随即告诉模型
 * 「满分 2 分」+「分值总和必须等于满分」，导致模型把「每个得分点 2 分」的题
 * 强行整理成「整题共 2 分」，AI 判分被错误细则压低给分。
 *
 * 修复：满分以试卷批改题目清单（state.grading.questions）为唯一基准——
 * 归一化精确匹配 → 题号族（base）兜底 → 清单没有该题才回退 2 分；
 * 另加写回前保守校验 rubricTotalMismatch()：细则明确写出整题总分且与题目
 * 满分不一致时提示（不硬拦），提取不到明确总分一律沉默（宁可漏报不误报）。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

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

// 从 app.js 提取 rubricTotalMismatch 函数源码并在沙箱中执行（浏览器文件无法 require）
function extractFn(name) {
  const start = appSrc.indexOf('function ' + name + '(');
  assert.ok(start >= 0, '未在 app.js 中找到 ' + name);
  let depth = 0;
  let i = appSrc.indexOf('{', start);
  const bodyStart = i;
  for (; i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') {
      depth--;
      if (!depth) break;
    }
  }
  return appSrc.slice(start, i + 1) + '\nmodule.exports = ' + name + ';';
}

const mod = { exports: {} };
new Function('module', extractFn('rubricTotalMismatch'))(mod);
const rubricTotalMismatch = mod.exports;

console.log('\n[契约：桥接函数以题目清单分值为基准]');
t('assistantReferenceSource 不再硬编码 points: 2', () => {
  const fnStart = appSrc.indexOf('function assistantReferenceSource(');
  assert.ok(fnStart >= 0, '缺少 assistantReferenceSource 函数');
  const fnSrc = appSrc.slice(fnStart, fnStart + 2600);
  assert.ok(fnSrc.indexOf('points: 2,') < 0, 'questions 组装不得再出现硬编码 points: 2');
  assert.ok(fnSrc.indexOf('assistantTargetQuestion(d.qid)') >= 0, '必须按归一化题号查询批改模块的真实题目');
  assert.ok(fnSrc.indexOf('parseQid(d.qid).base') >= 0, '需要题号族（base）兜底匹配');
  assert.ok(/points:\s*hit && Number\(hit\.points\) > 0 \? Number\(hit\.points\) : 2/.test(fnSrc),
    '查到题目用真实分值，查不到才回退 2');
});
t('写回路径挂满分值校验（提示不硬拦）', () => {
  const apply = appSrc.slice(appSrc.indexOf('function applyAssistantDraft('));
  const body = apply.slice(0, apply.indexOf('\nfunction '));
  assert.ok(body.indexOf('rubricTotalMismatch(d.rubric, q.points)') >= 0, '写回前必须校验细则总分与题目满分');
  assert.ok(body.indexOf('window.confirm') >= 0, '不一致时用 confirm 提示，用户可确认继续（不硬拦）');
});

console.log('\n[rubricTotalMismatch：明确总分才开口]');
t('细则总分与满分一致：放行', () => {
  assert.strictEqual(rubricTotalMismatch('每点 2 分，共 6 分。', 6), null);
  assert.strictEqual(rubricTotalMismatch('本题满分 10 分，按要点给分。', 10), null);
});
t('细则总分与满分不一致：报告差值', () => {
  const r = rubricTotalMismatch('每个得分点 2 分，共 2 分。', 10);
  assert.ok(r && r.declared === 2 && r.points === 10, '应报告「细则写 2 分、题目满分 10 分」');
  const r2 = rubricTotalMismatch('总分 4.5 分，言之有理即可。', 5);
  assert.ok(r2 && r2.declared === 4.5, '小数分值也能识别');
});
t('提取不到明确总分：一律沉默（宁可漏报不误报）', () => {
  [
    '每个得分点 2 分，最多 3 点。',
    '答出任意两点即得满分。',
    '观点 2 分，史实 2 分，逻辑 2 分，酌情给分。',
    '第(1)问满分 4 分，第(2)问满分 6 分。', // 「满分 X 分」不带「本题/全题」前缀多指小问，不解析
    ''
  ].forEach((text) => {
    assert.strictEqual(rubricTotalMismatch(text, 10), null, '不应误报：' + JSON.stringify(text));
  });
});
t('满分缺失或非法：不校验', () => {
  assert.strictEqual(rubricTotalMismatch('共 2 分', 0), null);
  assert.strictEqual(rubricTotalMismatch('共 2 分', undefined), null);
});
t('「本题满分 / 全题满分 / 总计」等整题措辞均识别', () => {
  assert.ok(rubricTotalMismatch('本题满分 4 分。', 10), '本题满分应识别为整题总分');
  assert.ok(rubricTotalMismatch('全题满分 4 分。', 10), '全题满分应识别为整题总分');
  assert.ok(rubricTotalMismatch('总计 4 分。', 10), '总计应识别为整题总分');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
