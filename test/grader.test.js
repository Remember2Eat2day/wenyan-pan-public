'use strict';

/**
 * 评分引擎单元测试（零依赖）：node test/grader.test.js
 */

const assert = require('assert');
const { normalizeText, parseNumber, splitBlanks, gradeQuestion, gradeSheet } = require('../src/grader');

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

console.log('\n[归一化与解析]');
t('全角转半角并去首尾空白', () => {
  assert.strictEqual(normalizeText('  ＡＢＣ  '), 'abc');
});
t('忽略大小写（可配置）', () => {
  assert.strictEqual(normalizeText('BeiJing', { caseSensitive: false }), 'beijing');
  assert.strictEqual(normalizeText('BeiJing', { caseSensitive: true }), 'BeiJing');
});
t('去除中文标点但保留小数点', () => {
  assert.strictEqual(normalizeText('12.5。'), '12.5');
});
t('折叠中间空白', () => {
  assert.strictEqual(normalizeText('北京   上海'), '北京 上海');
});
t('数值解析支持负数/小数/百分号', () => {
  assert.strictEqual(parseNumber('-3.5'), -3.5);
  assert.strictEqual(parseNumber('85%'), 85);
  assert.strictEqual(parseNumber('无'), null);
});

console.log('\n[多空拆分]');
t('按 | 拆分', () => {
  assert.deepStrictEqual(splitBlanks('甲|乙', '|', true), ['甲', '乙']);
});
t('按分号拆分', () => {
  assert.deepStrictEqual(splitBlanks('甲；乙', '|', true), ['甲', '乙']);
});
t('剥离小题编号前缀', () => {
  assert.deepStrictEqual(splitBlanks('1)甲 2)乙', '|', true), ['甲', '乙']);
});

console.log('\n[题型判定]');
t('exact：归一化后相等即满分', () => {
  const r = gradeQuestion({ type: 'exact', points: 4, standard: '北京' }, ' 北京 ');
  assert.strictEqual(r.score, 4);
  assert.strictEqual(r.matched, true);
});
t('exact：全角半角视为一致', () => {
  const r = gradeQuestion({ type: 'exact', points: 4, standard: 'ABC' }, 'abc');
  assert.strictEqual(r.score, 4);
});
t('exact：多候选标准答案任一命中', () => {
  const r = gradeQuestion({ type: 'exact', points: 4, standard: '甲\n乙' }, '乙');
  assert.strictEqual(r.score, 4);
});
t('exact：未配置标准答案标记 pending（按 0 分计，可改分）', () => {
  const r = gradeQuestion({ type: 'exact', points: 4, standard: '' }, '任意');
  assert.strictEqual(r.detail.pending, true);
});
t('numeric：容差内判对', () => {
  const r = gradeQuestion({ type: 'numeric', points: 6, standard: '12.5', tolerance: 0.1 }, '12.4');
  assert.strictEqual(r.score, 6);
});
t('numeric：超出容差判错', () => {
  const r = gradeQuestion({ type: 'numeric', points: 6, standard: '12.5', tolerance: 0.1 }, '15');
  assert.strictEqual(r.score, 0);
});
t('numeric：相对容差', () => {
  const r = gradeQuestion({ type: 'numeric', points: 6, standard: '100', tolerance: 0.05, toleranceType: 'rel' }, '104');
  assert.strictEqual(r.score, 6);
});
t('numeric：无法解析数值标记 pending（按 0 分计，可改分）', () => {
  const r = gradeQuestion({ type: 'numeric', points: 6, standard: '12.5' }, '看不清');
  assert.strictEqual(r.detail.pending, true);
});
t('multi：部分给分按比例', () => {
  const r = gradeQuestion({ type: 'multi', points: 5, standard: '甲|乙' }, '甲');
  assert.strictEqual(r.score, 2.5);
});
t('multi：全部正确给满分', () => {
  const r = gradeQuestion({ type: 'multi', points: 5, standard: '甲|乙' }, '甲|乙');
  assert.strictEqual(r.score, 5);
});
t('multi：忽略顺序仍判对', () => {
  const r = gradeQuestion({ type: 'multi', points: 5, standard: '甲|乙', ignoreOrder: true }, '乙|甲');
  assert.strictEqual(r.score, 5);
});
t('multi：关闭部分给分则全错为 0', () => {
  const r = gradeQuestion({ type: 'multi', points: 5, standard: '甲|乙', partialCredit: false }, '甲');
  assert.strictEqual(r.score, 0);
});
t('keyword：按命中数给分', () => {
  const r = gradeQuestion({ type: 'keyword', points: 4, standard: '', keywords: ['光合作用', '氧气'], keywordPoints: 1 }, '光合作用产生了氧气');
  assert.strictEqual(r.score, 2);
});
t('keyword：全对才得分模式', () => {
  const r = gradeQuestion({ type: 'keyword', points: 4, standard: '', keywords: ['甲', '乙'], allOrNothing: true }, '甲');
  assert.strictEqual(r.score, 0);
});
t('regex：匹配即满分', () => {
  const r = gradeQuestion({ type: 'regex', points: 3, standard: '', regex: '^A[、.]' }, 'A、选项');
  assert.strictEqual(r.score, 3);
});
t('ai：分数被限制在满分以内', () => {
  const r = gradeQuestion({ type: 'ai', points: 8, standard: 'x', __aiResult: { score: 12, reason: '' } }, '作答');
  assert.strictEqual(r.score, 8);
});
t('ai：最低得分比例生效', () => {
  const r = gradeQuestion({ type: 'ai', points: 8, standard: 'x', minScoreRatio: 0.3, __aiResult: { score: 1, reason: '' } }, '作答');
  assert.strictEqual(r.score, 2.4);
});
// v1.7.7 审计 A2：AI 常回带单位或全角的分值，Number() 会把它们变成 NaN 再静默记 0 分。
t('ai：「3.5分」按 3.5 计，不再静默归零', () => {
  const r = gradeQuestion({ type: 'ai', points: 8, standard: 'x', __aiResult: { score: '3.5分', reason: '' } }, '作答');
  assert.strictEqual(r.score, 3.5);
  assert.notStrictEqual(r.detail && r.detail.pending, true, '能解析的分值不该标成待人工');
});
t('ai：全角与「得 4 分」措辞都能解析', () => {
  assert.strictEqual(gradeQuestion({ type: 'ai', points: 8, standard: 'x', __aiResult: { score: '４' } }, '作答').score, 4);
  assert.strictEqual(gradeQuestion({ type: 'ai', points: 8, standard: 'x', __aiResult: { score: '得 6 分' } }, '作答').score, 6);
});
t('ai：真解析不了才按 0 分计，并把原文留在提示里', () => {
  const r = gradeQuestion({ type: 'ai', points: 8, standard: 'x', __aiResult: { score: '满分', reason: '' } }, '作答');
  assert.strictEqual(r.score, 0);
  assert.strictEqual(r.detail.pending, true, '必须标 pending，让「有提示」徽标亮起来');
  assert.ok(r.reason.indexOf('满分') >= 0, '提示里要带上模型原文：' + r.reason);
});
t('ai：gradeSheet 把无法解析的分值计入需人工留意', () => {
  const qs = [{ id: 'Q1', type: 'ai', points: 8, standard: 'x', __aiResult: { score: '看情况', reason: '' } }];
  const out = gradeSheet(qs, [{ qid: 'Q1', answer: '写了字', confidence: 0.99 }], {});
  const row = out.results.find((x) => x.qid === 'Q1');
  assert.strictEqual(row.needsAttention, true, '不可解析必须进徽标');
  assert.ok(row.infoNotes.some((n) => n.indexOf('无法解析') >= 0), '提示文案要说明原因：' + JSON.stringify(row.infoNotes));
});
t('manual：标记 pending，按 0 分计待人工改分', () => {
  const r = gradeQuestion({ type: 'manual', points: 4, standard: '' }, '作答');
  assert.strictEqual(r.detail.pending, true);
});
t('ai：gradeSheet 把零分三态标成 zeroReason（导出层不再塌缩）', () => {
  const qs = [
    { id: '1', type: 'ai', points: 4, standard: 'x', __aiResult: { score: 0 } },
    { id: '2', type: 'ai', points: 4, standard: 'x' }
  ];
  const out = gradeSheet(qs, [{ qid: '2', answer: '写了内容', confidence: 0.99 }], {});
  const byId = out.results.reduce((m, r) => { m[r.qid] = r; return m; }, {});
  assert.strictEqual(byId['1'].zeroReason, 'missing', '模型没返回该题 → missing');
  assert.strictEqual(byId['2'].zeroReason, '', '真判 0 分不是异常，不该被标出来');
  const blank = gradeSheet([{ id: '3', type: 'ai', points: 4, standard: 'x' }],
    [{ qid: '3', answer: '   ', confidence: 0.99 }], {});
  assert.strictEqual(blank.results[0].zeroReason, 'blank', '有题但作答为空 → blank');
});
t('未作答得 0 分', () => {
  const r = gradeQuestion({ type: 'exact', points: 4, standard: '北京' }, '   ');
  assert.strictEqual(r.score, 0);
  assert.strictEqual(r.reason, '未作答');
});

console.log('\n[整卷评分]');
t('低置信度照常给分，只附「把握较低」提示', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '北京', confidence: 0.4 }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'correct');
  assert.strictEqual(g.results[0].score, 4);
  assert.strictEqual(g.counts.review, 0);
  assert.ok(g.results[0].infoNotes.some((r) => r.indexOf('识别把握较低') >= 0));
});
t('阈值只影响提示：同一把握在低阈值无提示、高阈值有提示', () => {
  const qs = [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }];
  const items = [{ qid: 'Q1', answer: '北京', confidence: 0.6 }];
  const loose = gradeSheet(qs, items, { confidenceThreshold: 0.5 });
  const strict = gradeSheet(qs, items, { confidenceThreshold: 0.8 });
  assert.strictEqual(loose.results[0].status, 'correct', '0.6 ≥ 0.5 无提示');
  assert.strictEqual(loose.results[0].infoNotes.length, 0);
  assert.strictEqual(strict.results[0].status, 'correct', '分数不受阈值影响');
  assert.strictEqual(strict.results[0].score, 4);
  assert.ok(strict.results[0].infoNotes.some((r) => r.indexOf('识别把握较低') >= 0));
});
t('异常模型备注不再拦截，转为「AI 备注」提示', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '北京', confidence: 0.99, note: '涂改处有歧义' }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'correct');
  assert.strictEqual(g.results[0].score, 4);
  assert.ok(g.results[0].infoNotes.some((r) => r.indexOf('AI 备注（请留意）') >= 0));
});
t('笔误 / 史实错误 / 按原卷抄录类备注照常计分，仅作提示', () => {
  const note = '文中“始疑”疑为“开始”笔误；“新民主主义革命胜利”时间点写为1947年，属史实错误，按原卷抄录。';
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '北京', confidence: 0.99, note }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'correct');
  assert.strictEqual(g.results[0].score, 4);
  assert.strictEqual(g.results[0].reviewReasons.length, 0);
  assert.deepStrictEqual(g.results[0].infoNotes, [note]);
});
t('照片式笔误备注（flash 风格）不再把所有题打成待复核', () => {
  const notes = [
    '“别力”疑为“动力”或“武力”笔误',
    '时间点写为1947年，属史实错误，按原卷抄录',
    '跨页合并，照抄原文',
    '此句仅作参考，存档'
  ];
  const qs = notes.map((_, i) => ({ id: 'Q' + i, type: 'exact', points: 2, standard: '甲' }));
  const items = notes.map((note, i) => ({ qid: 'Q' + i, answer: '甲', confidence: 0.96, note }));
  const g = gradeSheet(qs, items, { confidenceThreshold: 0.75 });
  assert.strictEqual(g.counts.review, 0);
  assert.strictEqual(g.counts.correct, 4);
  assert.strictEqual(g.total, 8);
});
t('涂改痕迹 / 划掉重写类陈述性备注不触发复核（黑名单制）', () => {
  const notes = ['有涂改痕迹', '第3点有划掉重写痕迹，原文保留'];
  notes.forEach((note, i) => {
    const g = gradeSheet(
      [{ id: 'Q' + i, type: 'exact', points: 4, standard: '甲' }],
      [{ qid: 'Q' + i, answer: '甲', confidence: i === 0 ? 0.95 : 0.85, note }],
      { confidenceThreshold: 0.6 }
    );
    assert.strictEqual(g.results[0].status, 'correct', '备注不应触发复核：' + note);
    assert.strictEqual(g.results[0].reviewReasons.length, 0, '复核原因应为空：' + note);
    assert.deepStrictEqual(g.results[0].infoNotes, [note]);
  });
});
t('涂改痕迹与真正异常措辞并存时也只作提示，照常给分', () => {
  const note = '有涂改痕迹，但字迹模糊无法辨认';
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '甲' }],
    [{ qid: 'Q1', answer: '甲', confidence: 0.95, note }],
    { confidenceThreshold: 0.6 }
  );
  assert.strictEqual(g.results[0].status, 'correct');
  assert.strictEqual(g.results[0].score, 4);
  assert.ok(g.results[0].infoNotes.some((r) => r.indexOf('AI 备注（请留意）') >= 0));
});
t('真正异常措辞不再拦截，转为「AI 备注」提示', () => {
  const badNotes = ['字迹模糊无法辨认', '涂改处有歧义', '此处存疑', '看不清，请人工核对'];
  badNotes.forEach((note) => {
    const g = gradeSheet(
      [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
      [{ qid: 'Q1', answer: '北京', confidence: 0.99, note }],
      { confidenceThreshold: 0.75 }
    );
    assert.strictEqual(g.results[0].status, 'correct', '分数照常给出：' + note);
    assert.ok(g.results[0].infoNotes.some((r) => r.indexOf('AI 备注') >= 0), '备注应转提示：' + note);
  });
});
t('异常措辞与陈述性备注并存时统一为一条 AI 备注提示', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '北京', confidence: 0.99, note: '属史实错误，按原卷抄录，但字迹模糊无法辨认' }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'correct');
  assert.strictEqual(g.results[0].reviewReasons.length, 0);
  assert.ok(g.results[0].infoNotes.some((r) => r.indexOf('AI 备注（请留意）') >= 0));
});
t('不匹配且高置信度记为错题', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '上海', confidence: 0.95 }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'wrong');
  assert.strictEqual(g.total, 0);
  assert.strictEqual(g.fullScore, 4);
});
t('模型漏掉的题目按 0 分计并附提示', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }, { id: 'Q2', type: 'exact', points: 4, standard: '上海' }],
    [{ qid: 'Q1', answer: '北京', confidence: 0.95 }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.counts.review, 0);
  assert.strictEqual(g.counts.correct, 1);
  assert.strictEqual(g.counts.wrong, 1);
  assert.strictEqual(g.results[1].score, 0);
  assert.strictEqual(g.results[1].status, 'wrong');
  assert.ok(g.results[1].infoNotes.some((r) => r.indexOf('模型未返回') >= 0));
});
t('总分与满分统计正确', () => {
  const g = gradeSheet(
    [
      { id: 'Q1', type: 'exact', points: 4, standard: '北京' },
      { id: 'Q2', type: 'multi', points: 5, standard: '甲|乙' }
    ],
    [
      { qid: 'Q1', answer: '北京', confidence: 0.95 },
      { qid: 'Q2', answer: '甲', confidence: 0.95 }
    ],
    { confidenceThreshold: 0.75, rounding: 0.5 }
  );
  assert.strictEqual(g.total, 6.5);
  assert.strictEqual(g.fullScore, 9);
});
t('离散粒度为 1 时按整数取整', () => {
  const g = gradeSheet(
    [{ id: 'Q2', type: 'multi', points: 5, standard: '甲|乙' }],
    [{ qid: 'Q2', answer: '甲', confidence: 0.95 }],
    { confidenceThreshold: 0.75, rounding: 1 }
  );
  assert.strictEqual(g.total, 3);
});

console.log('\n[空白作答与兜底给分]');
t('空白作答直接记 0 分，附「作答为空」提示', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '   ', confidence: 0 }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'wrong');
  assert.strictEqual(g.results[0].score, 0);
  assert.strictEqual(g.counts.review, 0);
  assert.ok(g.results[0].infoNotes.some((r) => r.indexOf('作答为空') >= 0));
});
t('空白题不再叠加把握较低 / uncertain 提示（空白提示已足够）', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '', confidence: 0.1, uncertain: true }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'wrong');
  assert.deepStrictEqual(g.results[0].infoNotes, ['作答为空，按 0 分计']);
});
t('uncertain 且有作答：照常给分，附「不确定」提示', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'exact', points: 4, standard: '北京' }],
    [{ qid: 'Q1', answer: '北京', confidence: 0.9, uncertain: true }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'correct');
  assert.strictEqual(g.results[0].score, 4);
  assert.ok(g.results[0].infoNotes.some((r) => r.indexOf('不确定') >= 0));
});
t('manual 题按 0 分计，附「需人工判分」提示，可在改分面板修正', () => {
  const g = gradeSheet(
    [{ id: 'Q1', type: 'manual', points: 4, standard: '' }],
    [{ qid: 'Q1', answer: '一段作答', confidence: 0.99 }],
    { confidenceThreshold: 0.75 }
  );
  assert.strictEqual(g.results[0].status, 'wrong');
  assert.strictEqual(g.results[0].score, 0);
  assert.strictEqual(g.counts.review, 0);
  assert.ok(g.results[0].infoNotes.some((r) => r.indexOf('需人工判分') >= 0));
});
t('任何情况下分数都会被算出：漏识别 / 空白 / 低把握 / 异常备注混合卷', () => {
  const qs = [
    { id: 'Q1', type: 'exact', points: 4, standard: '北京' },
    { id: 'Q2', type: 'exact', points: 4, standard: '上海' },
    { id: 'Q3', type: 'exact', points: 4, standard: '广州' },
    { id: 'Q4', type: 'manual', points: 8, standard: '' }
  ];
  const items = [
    { qid: 'Q1', answer: '北京', confidence: 0.99 },
    { qid: 'Q2', answer: '   ', confidence: 0 },
    { qid: 'Q3', answer: '深圳', confidence: 0.3, note: '字迹模糊无法辨认' },
    { qid: 'Q4', answer: '长篇作答', confidence: 0.9 }
  ];
  const g = gradeSheet(qs, items, { confidenceThreshold: 0.75 });
  // 全部有分数、无 review
  assert.strictEqual(g.counts.review, 0);
  assert.strictEqual(g.review.length, 0);
  g.results.forEach((r) => {
    assert.ok(typeof r.score === 'number', r.qid + ' 必须有分数');
    assert.ok(r.status === 'correct' || r.status === 'wrong', r.qid + ' 状态必须是 correct/wrong');
    assert.deepStrictEqual(r.reviewReasons, []);
  });
  assert.strictEqual(g.total, 4); // 仅 Q1 得分
  assert.strictEqual(g.fullScore, 20);
});

console.log('\n[P0 回归：正则判分健壮性]');
t('非法正则不抛错、按 0 分计并给提示', () => {
  const q = { id: 'R1', type: 'regex', points: 5, regex: '(' }; // 非法：未闭合分组
  const r = gradeQuestion(q, '任意作答');
  assert.strictEqual(r.score, 0);
  assert.strictEqual(r.detail.pending, true);
  assert.strictEqual(r.detail.regexError, true);
  assert.ok(/无效/.test(r.reason), '理由应说明正则无效');
});
t('病态正则对超长作答不卡死（截断到上限）', () => {
  const q = { id: 'R2', type: 'regex', points: 5, regex: '^a+$' };
  const long = 'a'.repeat(5000); // 远超 2000 上限
  const r = gradeQuestion(q, long);
  assert.strictEqual(r.detail.truncated, true, '应标记已截断');
  assert.strictEqual(r.score, 5); // 截断后仍以 a 开头结尾，匹配成功
});
t('keywordPoints 配成非数值时回退均分而非 NaN', () => {
  const q = { id: 'K1', type: 'keyword', points: 4, keywords: '甲,乙', keywordPoints: 'abc' };
  const r = gradeQuestion(q, '甲');
  assert.ok(Number.isFinite(r.score), '分数必须是有限数，不能是 NaN');
  assert.strictEqual(r.score, 2); // 均分 4/2
});
t('整卷判分总分不为 NaN（keywordPoints 配错）', () => {
  const qs = [{ id: 'K2', type: 'keyword', points: 3, keywords: '甲,乙,丙', keywordPoints: null }];
  const g = gradeSheet(qs, [{ qid: 'K2', answer: '甲' }], {});
  assert.ok(Number.isFinite(g.total), '总分不能是 NaN');
  assert.strictEqual(g.total, 1);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
