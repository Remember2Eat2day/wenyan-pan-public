'use strict';

/**
 * 导出层零分状态回归（A5 + A3）：node test/export-attention.test.js
 *
 * A5：同样是 0 分，「没识别到 / 没作答 / 分值读不出」对老师是三件事。以前成绩单里
 *     客观题一律 ×、主观题一律数字 0，三态塌成一个值。
 * A3：判分失败的卷整行不进统计也不进导出，均分虚高、失败计数恒 0。
 *
 * 成绩单/CSV 的单元格文案走纯函数断言；接线部分走源码结构断言（导出要写文件，
 * 且依赖 window.Xlsx 与下载通道，不适合在假 DOM 里真跑）。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadApp } = require('./app-sandbox');

const { app, source } = loadApp();

test('零分三态各有自己的标签，正常得分不占位', () => {
  assert.strictEqual(app.zeroReasonTag({ zeroReason: 'missing' }), '未识别');
  assert.strictEqual(app.zeroReasonTag({ zeroReason: 'blank' }), '未作答');
  assert.strictEqual(app.zeroReasonTag({ zeroReason: 'unparsed' }), '分值待核');
  assert.strictEqual(app.zeroReasonTag({ zeroReason: '' }), '', '正常零分不该被标成异常');
  assert.strictEqual(app.zeroReasonTag({}), '', '历史数据没有该字段时留空，不报错');
});

test('需留意单元格按题号列出，用顿号相连', () => {
  const cell = app.attentionCellOf([
    { qid: 3, zeroReason: 'blank' },
    { qid: 5, zeroReason: 'missing' },
    { qid: 7, zeroReason: '' },
    { qid: 9, zeroReason: 'unparsed' }
  ]);
  assert.strictEqual(cell, '3未作答、5未识别、9分值待核');
  assert.strictEqual(app.attentionCellOf([{ qid: 1, zeroReason: '' }]), '');
  assert.strictEqual(app.attentionCellOf([]), '');
  assert.strictEqual(app.attentionCellOf(null), '', '缺参数不能抛错');
});

test('grader 产出 zeroReason，人工校正后由 mergedResults 清掉', () => {
  const grader = fs.readFileSync(path.join(__dirname, '..', 'src', 'grader.js'), 'utf8');
  assert.ok(/const zeroReason = !it .*it.missing.*\? 'missing'/.test(grader), 'grader 必须按三态给出 zeroReason');
  assert.ok(/zeroReason,/.test(grader), '结果对象要带出该字段');
  assert.ok(/zeroReason: '',/.test(source), '人工校正过的题要在 mergedResults 里清空 zeroReason');
});

test('成绩登记表已去掉「需留意」列；CSV 仍保留需留意列，失败卷仍进表', () => {
  assert.ok(/const header = \['班级', '姓名', '客观', '主观', '总分'\]\.concat/.test(source),
    '成绩单表头不应再含「需留意」列（用户拍板去掉）');
  assert.ok(!/p\.total\.score, p\.attention/.test(source), '成绩单数据行不应再写需留意单元格');
  assert.ok(/得分率,未得分数,提示数,需留意/.test(source), 'CSV 汇总表头需含「需留意」列');
  const excelBody = source.slice(source.indexOf('function exportExcel()'));
  assert.ok(/failedGroups\(\)\.forEach/.test(excelBody), '成绩单要追加判分失败的卷');
  assert.ok(/attention: '未判分'/.test(source), '失败卷的需留意仍写未判分（数据侧）');
});

test('failedGroups 按组 id 比对，不用对象引用', () => {
  const fn = source.slice(source.indexOf('function failedGroups()'));
  const body = fn.slice(0, fn.indexOf('\n}') + 2);
  assert.ok(/new Set\(doneGroups\(\)\.map\(\(g\) => g\.id\)\)/.test(body),
    '必须按 id 建集合：buildGroups 每次重建组对象，引用比较会把已判完的卷也算成失败');
  assert.ok(!/new Set\(doneGroups\(\)\)/.test(body), '不得再用组对象引用比对');
});

test('统计面板把未判分卷计入分母说明', () => {
  assert.ok(/failed: failedGroups\(\)/.test(source), 'statsCohort 需返回 failed 一堆');
  assert.ok(/未判分 \$\{cohort\.failed\.length\} 卷/.test(source), '顶部说明要显示未判分卷数');
  assert.ok(/均分按已判分的 \$\{active\.length\} 人计/.test(source), '必须写明均分分母是谁');
});
