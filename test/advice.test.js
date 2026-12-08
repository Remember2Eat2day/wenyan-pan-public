'use strict';

const assert = require('assert');
const path = require('path');
const A = require(path.join(__dirname, '..', 'src', 'advice'));

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓ ' + name); pass++; }
  catch (e) { console.error('  ✗ ' + name + ' → ' + e.message); fail++; }
}

console.log('\n[整体教师建议]');

t('本地建议汇总所有主观题失分点，不按单题拆分', () => {
  const s = {
    name: '张三',
    items: [
      { qid: '16（1）', score: 2, points: 6, answer: '汉代佣书业', breakdown: [{ name: '背景', score: 2, max: 4 }, { name: '影响', score: 0, max: 2 }] },
      { qid: '17（2）', score: 3, points: 7, answer: '两税法改变标准', breakdown: [{ name: '概括', score: 3, max: 5 }, { name: '评价', score: 0, max: 2 }] }
    ]
  };
  const out = A.buildLocalAdvice(s);
  assert.ok(out.indexOf('16（1）') >= 0 && out.indexOf('17（2）') >= 0, '应同时提到两道题的失分');
  assert.ok(out.length <= A.ADVICE_MAX_CHARS + 1, '应控制在 100 字内');
});

t('本地建议检测口语化表达', () => {
  const s = { name: '李四', items: [{ qid: '16', score: 5, points: 6, answer: '就是大概可能吧', breakdown: [] }] };
  const out = A.buildLocalAdvice(s);
  assert.ok(out.indexOf('口语') >= 0, '应提示口语化：' + out);
});

t('本地建议不评价字迹书写', () => {
  const s = { name: '王五', items: [{ qid: '16', score: 3, points: 6, answer: '字迹潦草但答案对', breakdown: [] }] };
  const out = A.buildLocalAdvice(s);
  assert.ok(out.indexOf('字迹') < 0 && out.indexOf('书写') < 0, '不应出现字迹判断：' + out);
});

t('本地建议对高分学生给出保持性反馈', () => {
  const s = { name: '赵六', items: [{ qid: '16', score: 6, points: 6, answer: '分点作答；第一，背景；第二，影响。', breakdown: [{ name: '背景', score: 3, max: 3 }, { name: '影响', score: 3, max: 3 }] }] };
  const out = A.buildLocalAdvice(s);
  assert.ok(out.indexOf('继续保持') >= 0, '应给出保持性反馈：' + out);
});

t('提示词明确禁止评价字迹、要求 100 字纯文本', () => {
  const msgs = A.buildAdviceMessages({ name: '张三', items: [{ qid: '16', score: 2, points: 6, answer: '作答', breakdownText: '背景 2/4', deductionText: '' }] });
  assert.strictEqual(msgs.length, 2);
  const sys = msgs[0].content;
  assert.ok(sys.indexOf('100 字') >= 0 && sys.indexOf('不要 JSON') >= 0, '系统提示应约束字数与格式');
  assert.ok(sys.indexOf('严禁评价字迹') >= 0, '系统提示应禁止字迹判断');
  assert.ok(msgs[1].content.indexOf('得分点明细') >= 0, '用户提示应携带得分点明细');
});

t('normalizeAdvice 去除代码围栏与前缀并截断到 100 字', () => {
  const s = A.normalizeAdvice('```教师建议：这是一段很长的建议文字，需要被截断以便放入表格单元格当中展示，所以我们准备了超过一百个字符的内容用来验证截断逻辑是否正常工作。```');
  assert.ok(s.indexOf('```') < 0 && s.indexOf('教师建议') < 0, '应清除围栏与前缀');
  assert.ok(s.length <= A.ADVICE_MAX_CHARS, '应截断到 100 字内，实际 ' + s.length);
});

t('normalizeAdvice 空输入返回空串（供失败留空）', () => {
  assert.strictEqual(A.normalizeAdvice(''), '');
  assert.strictEqual(A.normalizeAdvice(null), '');
});

t('演示通道始终返回非空建议', () => {
  assert.ok(A.demoAdvice({ name: '张三', items: [] }).length > 0);
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) process.exit(1);
