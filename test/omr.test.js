'use strict';

/**
 * 机读卡选择题单元测试：node test/omr.test.js
 * 覆盖答案键解析、填涂点判定与结果对象生成。
 */

const assert = require('assert');
const O = require('../public/omr.js');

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

console.log('\n[答案键解析]');
t('显式编号写法：1.A / 2、B / 3:C / 4 D / 5E', () => {
  const out = O.parseAnswerKey('1.A 2、B 3:C 4 D 5E', 5);
  assert.deepStrictEqual(out.answers, ['A', 'B', 'C', 'D', 'E']);
  assert.strictEqual(out.explicit, true);
  assert.deepStrictEqual(out.missing, []);
});

t('全角符号与括号写法也能解析', () => {
  const out = O.parseAnswerKey('（1）Ａ\n2．Ｂ\n3）Ｃ', 3);
  assert.deepStrictEqual(out.answers, ['A', 'B', 'C']);
});

t('连续字母写法按顺序对应题号', () => {
  const out = O.parseAnswerKey('ABCDA', 5);
  assert.deepStrictEqual(out.answers, ['A', 'B', 'C', 'D', 'A']);
  assert.strictEqual(out.explicit, false);
});

t('答案不足时列出缺失题号，不补猜', () => {
  const out = O.parseAnswerKey('1.A 3.C', 5);
  assert.deepStrictEqual(out.answers, ['A', '', 'C', '', '']);
  assert.deepStrictEqual(out.missing, [2, 4, 5]);
});

t('题数自定义到 15 题', () => {
  const out = O.parseAnswerKey('ABCABCABCABCABC', 15);
  assert.strictEqual(out.answers.length, 15);
  assert.strictEqual(out.answers[14], 'C');
});

console.log('\n[填涂点判定]');
t('明显最暗的一格判为答案', () => {
  const r = O.pickAnswer([0.8, 0.05, 0.02, 0.01], 4);
  assert.strictEqual(r.answer, 'A');
  assert.ok(r.confidence > 0.9);
});
t('墨迹低于阈值判为空白', () => {
  const r = O.pickAnswer([0.01, 0.03, 0.02, 0.01], 4);
  assert.strictEqual(r.answer, '');
  assert.strictEqual(r.reason, '未检测到清晰填涂');
});
t('两格墨迹接近判为疑似多选，不猜', () => {
  const r = O.pickAnswer([0.5, 0.45, 0.02, 0.01], 4);
  assert.strictEqual(r.answer, '');
  assert.ok(/多选/.test(r.reason));
});

t('印刷级墨迹（ink≈0.2）不算第二处填涂，主填涂明显时仍判单选', () => {
  const r = O.pickAnswer([0.88, 0.2, 0.18, 0.16], 4);
  assert.strictEqual(r.status, 'single');
  assert.strictEqual(r.answer, 'A');
  assert.ok(!/多选/.test(r.reason), '印刷字母不得触发疑似多选');
  assert.ok(!/不确定/.test(r.reason), '主填涂足够黑时不应被印刷字母判为不确定');
});

t('整题只有印刷字母时判空白，既不报多选也不猜答案', () => {
  const r = O.pickAnswer([0.22, 0.2, 0.19, 0.18], 4);
  assert.strictEqual(r.status, 'blank');
  assert.strictEqual(r.answer, '');
  assert.ok(!/多选/.test(r.reason));
});

t('弱填涂判为 uncertain，不猜答案', () => {
  const r = O.pickAnswer([0.34, 0.2, 0.02, 0.01], 4);
  assert.strictEqual(r.status, 'uncertain');
  assert.strictEqual(r.answer, '');
  assert.ok(/识别不确定/.test(r.reason));
});

t('真实双填涂仍判疑似多选（绝对门槛 + 相对比例都满足）', () => {
  const r = O.pickAnswer([0.86, 0.8, 0.2, 0.18], 4);
  assert.strictEqual(r.status, 'multiple');
  assert.strictEqual(r.answer, '');
  assert.ok(/多选/.test(r.reason));
  assert.ok(/A \/ B/.test(r.reason));
});

t('次高墨迹达标但差距过大时转人工复核，不硬判多选', () => {
  const r = O.pickAnswer([0.9, 0.42, 0.02, 0.01], 4);
  assert.strictEqual(r.status, 'uncertain');
  assert.strictEqual(r.answer, '');
});

console.log('\n[方案 E：成片度关卡]');
t('不传成片度时行为与旧版完全一致（回归保护）', () => {
  assert.strictEqual(O.pickAnswer([0.9, 0.45, 0.02, 0.01], 4).status, 'multiple');
  assert.strictEqual(O.pickAnswer([0.34, 0.2, 0.02, 0.01], 4).status, 'uncertain');
  assert.strictEqual(O.pickAnswer([0.22, 0.2, 0.19, 0.18], 4).status, 'blank');
});

t('ink 高但成片度低：印刷字迹不再冒充第二处填涂', () => {
  const r = O.pickAnswer([0.9, 0.45, 0.02, 0.01], 4, {
    solidities: [0.82, 0.06, 0, 0]
  });
  assert.strictEqual(r.status, 'single');
  assert.strictEqual(r.answer, 'A');
  assert.ok(!/多选/.test(r.reason));
});

t('两处都成片才判多选；一处成片一处印刷字判单选', () => {
  const both = O.pickAnswer([0.9, 0.85, 0.02, 0.01], 4, { solidities: [0.8, 0.75, 0, 0] });
  assert.strictEqual(both.status, 'multiple');
  const one = O.pickAnswer([0.9, 0.85, 0.02, 0.01], 4, { solidities: [0.8, 0.07, 0, 0] });
  assert.strictEqual(one.status, 'single');
  assert.strictEqual(one.answer, 'A');
});

t('整题只有印刷字迹（ink 高、成片度低）判空白，不猜答案', () => {
  const r = O.pickAnswer([0.46, 0.44, 0.43, 0.42], 4, {
    solidities: [0.05, 0.06, 0.04, 0.05]
  });
  assert.strictEqual(r.status, 'blank');
  assert.strictEqual(r.answer, '');
  assert.ok(!/多选/.test(r.reason));
});

t('多选题：成片度关卡同样挡住印刷字，且不抬高 best 漏判', () => {
  const r = O.pickAnswers([0.9, 0.7, 0.8, 0.02], 4, {
    solidities: [0.08, 0.75, 0.72, 0]
  });
  assert.strictEqual(r.answer, 'BC');
  assert.deepStrictEqual(r.answers, ['B', 'C']);
});
t('选项数可自定义为 2—8', () => {
  assert.deepStrictEqual(O.optionLetters(2), ['A', 'B']);
  assert.deepStrictEqual(O.optionLetters(6), ['A', 'B', 'C', 'D', 'E', 'F']);
  assert.deepStrictEqual(O.optionLetters(7), ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  assert.deepStrictEqual(O.optionLetters(8), ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  assert.strictEqual(O.pickAnswer([0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.9], 8).answer, 'H');
  const r = O.pickAnswer([0.02, 0.02, 0.9], 3);
  assert.strictEqual(r.answer, 'C');
});

t('答案键解析支持 H 与含 H 的多选集合', () => {
  const parsed = O.parseAnswerKey('1.H 2.ABH 3.CE', 3);
  assert.strictEqual(parsed.answers[0], 'H');
  assert.ok(parsed.answers[1].indexOf('H') >= 0 && parsed.answers[1].indexOf('B') >= 0);
});

console.log('\n[结果对象]');
t('按自定义分值计分，未识别题按 0 分计并附提示', () => {
  const result = O.buildOmrResult({
    sheetId: 'S1', name: '张三.png', pageCount: 1,
    keyAnswers: ['A', 'B', 'C'],
    detections: [
      { answer: 'A', confidence: 0.95, reason: '检测到填涂 A', scores: [0.9, 0.02, 0.01] },
      { answer: '', confidence: 0.1, reason: '未检测到清晰填涂', scores: [0.02, 0.02, 0.01] },
      { answer: 'D', confidence: 0.9, reason: '检测到填涂 D', scores: [0.01, 0.01, 0.9, 0.02] }
    ],
    points: [2, 3, 5],
    optionCount: 4,
    identity: { studentName: '张三', className: '5班' }
  });
  assert.strictEqual(result.status, 'done');
  assert.strictEqual(result.columnMode, 'omr');
  assert.strictEqual(result.studentName, '张三');
  assert.strictEqual(result.className, '5班');
  assert.strictEqual(result.total, 2);
  assert.strictEqual(result.fullScore, 10);
  assert.deepStrictEqual(result.counts, { total: 3, correct: 1, wrong: 2, review: 0 });
  assert.strictEqual(result.results[0].score, 2);
  assert.strictEqual(result.results[0].status, 'correct');
  assert.strictEqual(result.results[1].status, 'wrong', '未识别题直接按 0 分判 wrong');
  assert.strictEqual(result.results[1].score, 0);
  assert.ok(result.results[1].infoNotes.length > 0, '未识别题应附提示');
  assert.strictEqual(result.results[2].status, 'wrong');
  assert.strictEqual(result.results[2].score, 0);
});

t('答案键缺失该题按 0 分计并附提示，不猜答案', () => {
  const result = O.buildOmrResult({
    keyAnswers: ['A', ''],
    detections: [
      { answer: 'A', confidence: 0.9, reason: '检测到填涂 A' },
      { answer: 'B', confidence: 0.9, reason: '检测到填涂 B' }
    ],
    points: [2, 2]
  });
  assert.strictEqual(result.results[1].status, 'wrong');
  assert.strictEqual(result.results[1].score, 0);
  assert.ok(result.results[1].infoNotes.some((x) => /答案键/.test(x)));
});

t('原图缺失时全部按 0 分计并写明原因', () => {
  const result = O.buildOmrResult({
    keyAnswers: ['A', 'B'],
    points: [2, 2],
    failReason: '原图不可用：原始图片文件已丢失'
  });
  assert.strictEqual(result.counts.review, 0);
  assert.strictEqual(result.counts.wrong, 2);
  assert.strictEqual(result.total, 0);
  assert.ok(result.results[0].infoNotes[0].includes('原图不可用'));
});

t('识别不确定题按 0 分计、不猜答案、附提示，不影响同卷其他题', () => {
  const result = O.buildOmrResult({
    keyAnswers: ['A', 'B'],
    points: [2, 2],
    detections: [
      { answer: '', status: 'uncertain', confidence: 0, reason: '识别不确定（填涂过弱，请留意核对）' },
      { answer: 'B', status: 'single', confidence: 0.9, reason: '检测到填涂 B' }
    ]
  });
  assert.strictEqual(result.results[0].status, 'wrong');
  assert.strictEqual(result.results[0].studentAnswer, '');
  assert.strictEqual(result.results[0].score, 0);
  assert.ok(result.results[0].infoNotes.some((x) => /识别不确定/.test(x)));
  assert.strictEqual(result.results[1].status, 'correct');
  assert.strictEqual(result.results[1].score, 2);
  assert.deepStrictEqual(result.counts, { total: 2, correct: 1, wrong: 1, review: 0 });
});

console.log('\n[布局：栏分组网格]');
t('三栏×5题：题1在左上、题6在第二栏、题11在第三栏', () => {
  const layout = O.LAYOUT_PRESETS.columns3x5;
  const rects = O.cellRects(15, 4, { x: 0, y: 0, w: 1, h: 1 }, 900, 1200, layout);
  assert.strictEqual(rects.length, 15);
  assert.strictEqual(rects[0].length, 4);
  // 题1 在第一栏（x 较小），题6 在第二栏（x≈1/3），题11 在第三栏（x≈2/3）
  const xOf = (q) => rects[q - 1][0].x / 900;
  assert.ok(xOf(1) < 0.1, '题1 应在第一栏左侧');
  assert.ok(Math.abs(xOf(6) - 1 / 3) < 0.06, '题6 应在第二栏');
  assert.ok(Math.abs(xOf(11) - 2 / 3) < 0.06, '题11 应在第三栏');
  // 同一栏内题1与题2纵向排列，y 不同、x 相同
  assert.ok(rects[0][0].y < rects[1][0].y, '题2 应在题1 下方');
  assert.strictEqual(rects[0][0].x, rects[1][0].x, '同栏题目 x 对齐');
  // 选项 A/B/C/D 横向排列，y 相同、x 递增
  for (let c = 1; c < 4; c++) {
    assert.ok(rects[0][c].x > rects[0][c - 1].x, '选项应横向排列');
    assert.strictEqual(rects[0][c].y, rects[0][0].y, '同一题选项 y 相同');
  }
});

t('版式容量不足时自动扩容，尾题不会挤在最后一栏重叠', () => {
  // 3 栏 × 3 行只能放 9 题，但题数是 12；应自动扩成 3 栏 × 4 行。
  const rects = O.cellRects(12, 4, { x: 0, y: 0, w: 1, h: 1 }, 900, 1200, { columns: 3, rowsPerColumn: 3 });
  assert.strictEqual(rects.length, 12);
  const keys = rects.map((r) => Math.round(r[0].x) + ':' + Math.round(r[0].y));
  assert.strictEqual(new Set(keys).size, 12, '每题采样框位置必须唯一');
  const xOf = (q) => rects[q - 1][0].x / 900;
  const yOf = (q) => rects[q - 1][0].y / 1200;
  assert.ok(Math.abs(xOf(10) - 2 / 3) < 0.06, '题10 应仍在第三栏，而不是复用最后一列');
  assert.ok(yOf(10) > yOf(9), '题10 应在题9 下方的新一行');
});

t('单栏版式：15 题纵向一列', () => {
  const layout = { columns: 1, rowsPerColumn: 15, labelRatio: 0.22 };
  const rects = O.cellRects(15, 4, { x: 0, y: 0, w: 1, h: 1 }, 900, 1200, layout);
  for (let q = 1; q < 15; q++) {
    assert.ok(rects[q][0].y > rects[q - 1][0].y, '题号应逐行下移');
    assert.strictEqual(rects[q][0].x, rects[q - 1][0].x, '单栏 x 不变');
  }
});

t('顶部/底部跳过会压缩可用高度', () => {
  const base = O.cellRects(5, 4, { x: 0, y: 0, w: 1, h: 1 }, 900, 1200, { columns: 1, rowsPerColumn: 5 });
  const skipped = O.cellRects(5, 4, { x: 0, y: 0, w: 1, h: 1 }, 900, 1200, { columns: 1, rowsPerColumn: 5, topSkip: 0.2, bottomSkip: 0.2 });
  assert.ok(skipped[0][0].y > base[0][0].y, '顶部跳过后首行下移');
  const baseH = base[0][0].h, skipH = skipped[0][0].h;
  assert.ok(skipH < baseH, '跳过后每行变矮');
});

/** 构造一个假 canvas：默认白底，在指定格子画黑块，模拟 2B 填涂。 */
function makeCanvas(width, height, paintCells, background) {
  const bg = background === undefined ? 255 : background;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg; data[i * 4 + 1] = bg; data[i * 4 + 2] = bg; data[i * 4 + 3] = 255;
  }
  const paint = (x, y, w, h, value) => {
    const v = value === undefined ? 20 : value;
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(width, Math.floor(x + w)), y1 = Math.min(height, Math.floor(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const p = (yy * width + xx) * 4;
      data[p] = v; data[p + 1] = v; data[p + 2] = v;
    }
  };
  return {
    width, height,
    getContext: () => ({ getImageData: (sx, sy, sw, sh) => {
      const out = new Uint8ClampedArray(sw * sh * 4);
      for (let yy = 0; yy < sh; yy++) for (let xx = 0; xx < sw; xx++) {
        const s = ((sy + yy) * width + (sx + xx)) * 4;
        const d = (yy * sw + xx) * 4;
        out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; out[d + 3] = 255;
      }
      return { data: out };
    } }),
    _paint: paint
  };
}

console.log('\n[端到端：三栏答题卡填涂识别]');
t('模拟样例答题卡：三栏×5题，逐题填涂能正确识别', () => {
  const W = 900, H = 1200;
  const layout = O.LAYOUT_PRESETS.columns3x5;
  const grid = { x: 0.1, y: 0.35, w: 0.8, h: 0.4 };
  const wanted = [
    'D', 'B', 'D', 'B', 'D',   // 1-5
    'C', 'D', 'C', 'C', 'C',   // 6-10
    'D', 'B', 'A', 'B', 'C'    // 11-15
  ];
  const cv = makeCanvas(W, H);
  const rects = O.cellRects(15, 4, grid, W, H, layout);
  const letters = ['A', 'B', 'C', 'D'];
  wanted.forEach((ans, qi) => {
    const ci = letters.indexOf(ans);
    const rc = rects[qi][ci];
    cv._paint(rc.x + rc.w * 0.15, rc.y + rc.h * 0.15, rc.w * 0.7, rc.h * 0.7);
  });
  const out = O.detectFromCanvas(cv, 15, 4, grid, { layout });
  assert.strictEqual(out.detections.length, 15);
  assert.strictEqual(out.rects.length, 15);
  const got = out.detections.map((d) => d.answer).join('');
  assert.strictEqual(got, wanted.join(''), '识别答案应与填涂一致，实际 ' + got);
});

t('空白题不误判为已填涂（印刷字母基线不触发）', () => {
  const W = 900, H = 1200;
  const grid = { x: 0.1, y: 0.35, w: 0.8, h: 0.4 };
  const cv = makeCanvas(W, H);
  const out = O.detectFromCanvas(cv, 15, 4, grid, { layout: O.LAYOUT_PRESETS.columns3x5 });
  assert.ok(out.detections.every((d) => d.answer === ''), '全白卡应全部识别为未填涂');
});

console.log('\n[方案 E：真实画布上的印刷笔画 vs 涂黑块]');
t('实心涂黑成片度高，分散印刷笔画成片度低', () => {
  const W = 400, H = 120;
  const grid = { x: 0, y: 0, w: 1, h: 1 };
  const layout = { columns: 1, rowsPerColumn: 1, labelRatio: 0 };
  const cv = makeCanvas(W, H);
  const rects = O.cellRects(1, 4, grid, W, H, layout)[0];
  const a = rects[0], b = rects[1];
  // A 格：2B 涂成一整片
  cv._paint(a.x + a.w * 0.15, a.y + a.h * 0.15, a.w * 0.7, a.h * 0.7, 20);
  // B 格：四条互不相连的粗笔画，模拟印在框内的字母（ink 不低但不连片）
  const sx = b.x + b.w * 0.22, sw = b.w * 0.56;
  for (let i = 0; i < 4; i++) {
    cv._paint(sx, b.y + b.h * (0.26 + i * 0.14), sw, b.h * 0.05, 20);
  }
  const ctx = cv.getContext('2d');
  const sa = O.cellSample(ctx, a.x, a.y, a.w, a.h, {});
  const sb = O.cellSample(ctx, b.x, b.y, b.w, b.h, {});
  assert.ok(sa.solidity >= 0.5, '实心涂黑成片度应高，实际 ' + sa.solidity);
  assert.ok(sb.solidity < 0.16, '分散笔画成片度应低，实际 ' + sb.solidity);
  assert.ok(sb.ink >= 0.2, '印刷笔画 ink 需足够高以构成干扰，实际 ' + sb.ink);
});

t('整卡识别：粗印刷字 + 一处涂黑仍判单选，不误报多选', () => {
  const W = 400, H = 120;
  const grid = { x: 0, y: 0, w: 1, h: 1 };
  const layout = { columns: 1, rowsPerColumn: 1, labelRatio: 0 };
  const cv = makeCanvas(W, H);
  const rects = O.cellRects(1, 4, grid, W, H, layout)[0];
  const c = rects[2];
  cv._paint(c.x + c.w * 0.15, c.y + c.h * 0.15, c.w * 0.7, c.h * 0.7, 20);
  rects.forEach((rc, i) => {
    if (i === 2) return;
    const sx = rc.x + rc.w * 0.22, sw = rc.w * 0.56;
    for (let k = 0; k < 4; k++) {
      cv._paint(sx, rc.y + rc.h * (0.26 + k * 0.14), sw, rc.h * 0.05, 60);
    }
  });
  const out = O.detectFromCanvas(cv, 1, 4, grid, { layout });
  const d = out.detections[0];
  assert.strictEqual(d.status, 'single');
  assert.strictEqual(d.answer, 'C');
  assert.ok(d.solidities[2] > 0.5, '涂黑格应成片');
  assert.ok(d.solidities[0] < 0.16, '印刷字格应不成片');
});

console.log('\n[端到端：灰底扫描件与格内印刷字母]');
t('灰底 130 的扫描件：自适应阈值认出真实填涂，固定阈值会整片误判', () => {
  const W = 400, H = 120;
  const grid = { x: 0, y: 0, w: 1, h: 1 };
  const layout = { columns: 1, rowsPerColumn: 1, labelRatio: 0, topSkip: 0, bottomSkip: 0 };
  const cv = makeCanvas(W, H, null, 130);
  const rects = O.cellRects(1, 4, grid, W, H, layout);
  const b = rects[0][1];
  cv._paint(b.x + b.w * 0.15, b.y + b.h * 0.15, b.w * 0.7, b.h * 0.7, 50);
  const a = rects[0][0];
  cv._paint(a.x + a.w * 0.45, a.y + a.h * 0.45, a.w * 0.12, a.h * 0.12, 100);
  const ad = O.detectFromCanvas(cv, 1, 4, grid, { layout });
  assert.strictEqual(ad.detections[0].status, 'single');
  assert.strictEqual(ad.detections[0].answer, 'B');
  assert.ok(ad.detections[0].scores[0] < 0.28, '印刷字母墨迹应低于噪声门槛');
  const fixed = O.detectFromCanvas(cv, 1, 4, grid, { layout, adaptive: false, threshold: 150 });
  assert.strictEqual(fixed.detections[0].status, 'multiple', '固定阈值在灰底上会整片误判，反证自适应有效');
});

t('四个框都印有字母且没有填涂：判空白，不误报多选', () => {
  const W = 400, H = 120;
  const grid = { x: 0, y: 0, w: 1, h: 1 };
  const layout = { columns: 1, rowsPerColumn: 1, labelRatio: 0 };
  const cv = makeCanvas(W, H);
  const rects = O.cellRects(1, 4, grid, W, H, layout);
  rects[0].forEach((rc) => {
    cv._paint(rc.x + rc.w * 0.4, rc.y + rc.h * 0.3, rc.w * 0.2, rc.h * 0.4, 60);
  });
  const out = O.detectFromCanvas(cv, 1, 4, grid, { layout });
  assert.strictEqual(out.detections[0].status, 'blank');
  assert.strictEqual(out.detections[0].answer, '');
  assert.ok(out.detections[0].scores.every((s) => s < 0.42), '印刷字母墨迹不应超过绝对填涂门槛');
});

t('印刷字母 + 明显填涂同题：判单选，不判不确定', () => {
  const W = 400, H = 120;
  const grid = { x: 0, y: 0, w: 1, h: 1 };
  const layout = { columns: 1, rowsPerColumn: 1, labelRatio: 0 };
  const cv = makeCanvas(W, H);
  const rects = O.cellRects(1, 4, grid, W, H, layout);
  rects[0].forEach((rc, i) => {
    if (i === 2) return;
    cv._paint(rc.x + rc.w * 0.4, rc.y + rc.h * 0.3, rc.w * 0.2, rc.h * 0.4, 70);
  });
  const c = rects[0][2];
  cv._paint(c.x + c.w * 0.15, c.y + c.h * 0.15, c.w * 0.7, c.h * 0.7, 20);
  const out = O.detectFromCanvas(cv, 1, 4, grid, { layout });
  assert.strictEqual(out.detections[0].status, 'single');
  assert.strictEqual(out.detections[0].answer, 'C');
});

t('多选题：一次取所有明显填涂项', () => {
  const r = O.pickAnswers([0.02, 0.9, 0.02, 0.88, 0.02, 0.02, 0.85], 7);
  assert.strictEqual(r.answer, 'BDG');
  assert.deepStrictEqual(r.answers, ['B', 'D', 'G']);
  assert.strictEqual(O.pickAnswers([0.02, 0.03, 0.02], 3).answer, '');
});

t('答案键支持多选集合写法', () => {
  const parsed = O.parseAnswerKey('1.A 2.ABD 3.CE', 3);
  assert.deepStrictEqual(parsed.answers, ['A', 'ABD', 'CE']);
});

t('填涂区按栏数/每栏题数或均分推算题号范围', () => {
  assert.deepStrictEqual(O.blockQuestionRanges(15, 3, 3, 5), [
    { start: 1, count: 5 }, { start: 6, count: 5 }, { start: 11, count: 5 }
  ]);
  assert.deepStrictEqual(O.blockQuestionRanges(15, 2, 3, 8), [
    { start: 1, count: 8 }, { start: 9, count: 7 }
  ]);
  assert.deepStrictEqual(O.blockQuestionRanges(15, 3, 2, 8), [
    { start: 1, count: 5 }, { start: 6, count: 5 }, { start: 11, count: 5 }
  ]);
});

function multiResult(answer, standard, rule, point) {
  return O.buildOmrResult({
    sheetId: 'S1', name: 'multi.png', pageCount: 1,
    keyAnswers: [standard], points: [point], rules: [rule],
    detections: [{ qid: '1', answer: answer, answers: answer.split(''), confidence: 0.9, reason: '检测到填涂 ' + answer, scores: [] }]
  });
}

t('多选题：完全一致规则，顺序不同但集合相同算全对', () => {
  const r = multiResult('DBA', 'ABD', { mode: 'exact', maxSelect: 3 }, 6);
  assert.strictEqual(r.results[0].status, 'correct');
  assert.strictEqual(r.results[0].score, 6);
  const wrong = multiResult('AB', 'ABD', { mode: 'exact', maxSelect: 3 }, 6);
  assert.strictEqual(wrong.results[0].status, 'wrong');
  assert.strictEqual(wrong.results[0].score, 0);
});

t('多选题：部分给分规则按命中/错涂计分并 capped 到满分', () => {
  const r = multiResult('ABF', 'ABD', { mode: 'partial', maxSelect: 3, correctPoint: 2, wrongPoint: -1 }, 6);
  assert.strictEqual(r.results[0].score, 3);
  assert.strictEqual(r.results[0].status, 'wrong');
  const full = multiResult('ABD', 'ABD', { mode: 'partial', maxSelect: 3, correctPoint: 2, wrongPoint: -1 }, 6);
  assert.strictEqual(full.results[0].score, 6);
  assert.strictEqual(full.results[0].status, 'correct');
});

t('多选题：填涂数超过上限直接 0 分', () => {
  const r = multiResult('ABCE', 'ABC', { mode: 'partial', maxSelect: 3, correctPoint: 2, wrongPoint: 0 }, 6);
  assert.strictEqual(r.results[0].score, 0);
  assert.strictEqual(r.results[0].status, 'wrong');
  assert.ok(/超过上限/.test(r.results[0].reason));
});

console.log('\n[就地改判 scoreChoice 与整批判分口径一致]');
[
  ['B', 'B', { mode: 'single' }, 2],
  ['C', 'B', { mode: 'single' }, 2],
  ['', 'B', { mode: 'single' }, 2],
  ['B', '', { mode: 'single' }, 2],
  ['bd', 'B D', { mode: 'exact', maxSelect: 3 }, 4],
  ['BD', 'DB', { mode: 'exact', maxSelect: 3 }, 4],
  ['B', 'BD', { mode: 'exact', maxSelect: 3 }, 4],
  ['ABD', 'ABD', { mode: 'partial', maxSelect: 3, correctPoint: 2, wrongPoint: -1 }, 6],
  ['ABCE', 'ABC', { mode: 'partial', maxSelect: 3, correctPoint: 2, wrongPoint: 0 }, 6],
  ['AC', 'ABD', { mode: 'partial', maxSelect: 3, correctPoint: 2, wrongPoint: -1 }, 6]
].forEach(([ans, std, rule, point]) => {
  t(`判分一致：${ans || '空'} vs 标准 ${std || '空'}（${rule.mode}）`, () => {
    const batch = multiResult(ans, std, rule, point);
    assert.strictEqual(O.scoreChoice(ans, std, rule, point), batch.results[0].score);
  });
});

t('scoreChoice 满分不会溢出、负扣分不出现', () => {
  assert.strictEqual(O.scoreChoice('AB', 'AB', { mode: 'partial', maxSelect: 3, correctPoint: 9, wrongPoint: -9 }, 6), 6);
  assert.strictEqual(O.scoreChoice('AX', 'AB', { mode: 'partial', maxSelect: 3, correctPoint: 2, wrongPoint: -5 }, 6), 0);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
