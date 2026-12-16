'use strict';

/**
 * 导出按班级排序（2.1.1）：
 *   · 成绩登记表 / 评分明细各新增第三张「按班级排序」工作表；
 *   · 考试分析卡弹窗新增「学生顺序」选择器（文件顺序 / 班级顺序）；
 *   · 班级口径：年级 → 班号（数值）→ 姓名拼音 → 导入顺序（稳定）。
 *
 * 这里只测纯函数与静态结构，不跑浏览器（与 region-baseline 的假 DOM 同一套路）。
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { loadApp } = require('./app-sandbox');

const pub = (f) => path.join(__dirname, '..', 'public', f);
// vm 上下文必须在读源码之前建好：loadApp 会把 public/app.js 整份跑进假 DOM。
const { app, source } = loadApp();
const HTML = fs.readFileSync(pub('index.html'), 'utf8');

test('年级序号：初一到高三依次 1–6，没有年级信息返回 0', () => {
  assert.equal(app.gradeRankOf('高三5班'), 6);
  assert.equal(app.gradeRankOf('高二（3）班'), 5);
  assert.equal(app.gradeRankOf('高一2班'), 4);
  assert.equal(app.gradeRankOf('初三1班'), 3);
  assert.equal(app.gradeRankOf('初二12班'), 2);
  assert.equal(app.gradeRankOf('初一1班'), 1);
  // 只有班号（没框身份区的年级）与空值都算"无年级"
  assert.equal(app.gradeRankOf('5班'), 0);
  assert.equal(app.gradeRankOf(''), 0);
  assert.equal(app.gradeRankOf('未分班'), 0);
  assert.equal(app.gradeRankOf(null), 0);
});

test('班号按数值提取，1 班 < 2 班 < 10 班（不是字符串序）', () => {
  assert.equal(app.clsKeyOf('高三5班'), 5);
  assert.equal(app.clsKeyOf('5班'), 5);
  assert.equal(app.clsKeyOf('高二（3）班'), 3);
  assert.equal(app.clsKeyOf('未分班'), '');
  const rows = [
    { idx: 0, clsText: '5班', cls: 10, name: '甲' },
    { idx: 1, clsText: '5班', cls: 2, name: '乙' },
    { idx: 2, clsText: '5班', cls: 1, name: '丙' }
  ];
  assert.deepEqual(rows.slice().sort(app.compareByClass).map((r) => r.cls), [1, 2, 10]);
});

test('跨年级不混：高二1班 排在 高三1班 之前', () => {
  const rows = [
    { idx: 0, clsText: '高三1班', cls: 1, name: '甲' },
    { idx: 1, clsText: '高二1班', cls: 1, name: '乙' }
  ];
  assert.deepEqual(
    rows.slice().sort(app.compareByClass).map((r) => r.clsText),
    ['高二1班', '高三1班']
  );
});

test('没分班的排最后，且不打断按班里已分好的顺序', () => {
  const rows = [
    { idx: 0, clsText: '', cls: '', name: '无班级甲' },
    { idx: 1, clsText: '3班', cls: 3, name: '王二' },
    { idx: 2, clsText: '', cls: '', name: '无班级乙' },
    { idx: 3, clsText: '3班', cls: 3, name: '阿一' }
  ];
  const out = rows.slice().sort(app.compareByClass);
  assert.deepEqual(out.map((r) => r.name), ['阿一', '王二', '无班级甲', '无班级乙']);
});

test('同班同名的保持导入顺序（稳定排序，导出顺序不跳动）', () => {
  const rows = [
    { idx: 3, clsText: '1班', cls: 1, name: '同名' },
    { idx: 1, clsText: '1班', cls: 1, name: '同名' },
    { idx: 2, clsText: '1班', cls: 1, name: '同名' }
  ];
  assert.deepEqual(rows.slice().sort(app.compareByClass).map((r) => r.idx), [1, 2, 3]);
});

test('sortPeopleByClass 不改原数组，并把每题结果与教师建议一起带走', () => {
  const people = [
    { clsText: '高三3班', cls: 3, name: '王二', total: { score: 80 }, results: ['乙'], advice: 'B' },
    { clsText: '高三3班', cls: 3, name: '阿一', total: { score: 90 }, results: ['甲'], advice: 'A' }
  ];
  const out = app.sortPeopleByClass(people);
  assert.deepEqual(out.map((p) => p.advice), ['A', 'B']);
  assert.deepEqual(out.map((p) => p.results), [['甲'], ['乙']]);
  // 原数组顺序不变（导出各页签复用同一份 people，不能互相污染）
  assert.deepEqual(people.map((p) => p.advice), ['B', 'A']);
});

test('sortGroupsByClass 按身份区班级重排答题卡（分析卡班级顺序）', () => {
  const info = {
    g1: { className: '高三2班', studentName: '张三' },
    g2: { className: '高三1班', studentName: '李四' },
    g3: { className: '', studentName: '' }
  };
  const realGroupResult = app.groupResult;
  app.groupResult = (g) => info[g.id];
  try {
    const groups = [{ id: 'g1', name: 'c.png' }, { id: 'g2', name: 'b.png' }, { id: 'g3', name: 'a.png' }];
    assert.deepEqual(app.sortGroupsByClass(groups).map((g) => g.id), ['g2', 'g1', 'g3']);
    // 原数组不动
    assert.deepEqual(groups.map((g) => g.id), ['g1', 'g2', 'g3']);
  } finally {
    app.groupResult = realGroupResult;
  }
});

test('两个 Excel 导出各产出三张工作表，第三张是「按班级排序」', () => {
  // 结构断言：两处各一张按班级排序表，且都走 sortPeopleByClass(people)
  assert.equal((source.match(/'按班级排序'/g) || []).length, 2);
  // 两处都必须是「先按班级排序、再交给 buildRows」，不能各写一套口径
  // （评分明细直接 buildRows(sortPeopleByClass(people))；成绩登记表改为 classOrdered → classPlain）
  assert.ok(source.includes('buildRows(sortPeopleByClass(people))')
    && source.includes('const classOrdered = sortPeopleByClass(people);')
    && source.includes('const classPlain = buildRows(classOrdered);'),
    '两处都须先按班级排序再交给 buildRows');
  // 原有两张表的页签名不许被改掉（老档案行为不变）
  assert.ok(source.includes("name: '按成绩排序'"));
  assert.ok(source.includes("name: '按文件顺序'"));
});

test('考试分析卡弹窗有「学生顺序」两选项；工具栏不引入导出排序选择器', () => {
  const block = HTML.match(/<select id="exportCardOrder"[\s\S]*?<\/select>/);
  assert.ok(block, '缺少 #exportCardOrder');
  assert.equal((block[0].match(/<option/g) || []).length, 2, '必须是两个选项');
  assert.match(block[0], /value="file"[^>]*>按文件顺序/);
  assert.match(block[0], /value="class"[^>]*>按班级顺序/);
  // 默认值 = 文件顺序（老行为不变）：第一项排在最前
  assert.ok(block[0].indexOf('value="file"') < block[0].indexOf('value="class"'));
  // 用户明确不要「工具栏上的全局导出排序选择器」
  assert.equal(HTML.includes('id="exportOrder"'), false, '不应新增工具栏导出排序选择器');
});
