'use strict';

/**
 * 零依赖 XLSX 生成器单元测试：node test/xlsx.test.js
 * 覆盖 CRC32、ZIP 结构、XML 转义、列字母、多工作表与中文。
 */

const assert = require('assert');
const zlib = require('zlib');
const X = require('../public/xlsx.js');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

console.log('\n[基础工具]');
t('CRC32 对 "123456789" 应为 0xCBF43926', () => {
  assert.strictEqual(X.crc32(Buffer.from('123456789')), 0xCBF43926);
});

t('列字母换算 1/26/27/702', () => {
  assert.strictEqual(X.colLetter(1), 'A');
  assert.strictEqual(X.colLetter(26), 'Z');
  assert.strictEqual(X.colLetter(27), 'AA');
  assert.strictEqual(X.colLetter(702), 'ZZ');
});

t('XML 转义处理特殊字符', () => {
  assert.strictEqual(X.escapeXml('a&b<c>"d\'e'), 'a&amp;b&lt;c&gt;&quot;d&apos;e');
});

t('中文 UTF-8 编码正确', () => {
  const bytes = X.utf8('姓名');
  assert.ok(bytes.length === 6, '两个汉字应编码为 6 字节');
  assert.strictEqual(Buffer.from(bytes).toString('utf8'), '姓名');
});

console.log('\n[ZIP 结构]');
t('store 模式 ZIP 可被解压并还原文件', () => {
  const files = [
    { name: 'a.txt', data: X.utf8('hello') },
    { name: '中文/b.txt', data: X.utf8('中文内容') }
  ];
  const zip = X.zipStore(files);
  // 用系统 unzip 不可用，这里手工解析 local header 验证签名与内容
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.strictEqual(dv.getUint32(0, true), 0x04034b50, '首文件应为 local header 签名');
  const nameLen = dv.getUint16(26, true);
  const extraLen = dv.getUint16(28, true);
  const name = Buffer.from(zip.slice(30, 30 + nameLen)).toString('utf8');
  assert.strictEqual(name, 'a.txt');
  const dataStart = 30 + nameLen + extraLen;
  const dataSize = dv.getUint32(18, true);
  assert.strictEqual(Buffer.from(zip.slice(dataStart, dataStart + dataSize)).toString(), 'hello');
  // 末尾应是 EOCD
  assert.strictEqual(dv.getUint32(zip.length - 22, true), 0x06054b50);
});

console.log('\n[XLSX 构建]');
t('生成标准 xlsx：签名、必需部件齐全', () => {
  const bytes = X.build({
    sheets: [{ name: '得分明细', columns: [{ title: '姓名', width: 12 }, '题号', '得分'], rows: [['姓名', '题号', '得分'], ['张三', '16（2）', 5]] }]
  });
  assert.ok(bytes instanceof Uint8Array);
  assert.strictEqual(new DataView(bytes.buffer).getUint32(0, true), 0x04034b50);

  // 用 zlib 无法直接解 store，改为在字节流中搜索关键字符串（UTF-8）
  const text = Buffer.from(bytes).toString('latin1');
  assert.ok(text.indexOf('[Content_Types].xml') >= 0, '缺少 Content_Types');
  assert.ok(text.indexOf('xl/workbook.xml') >= 0, '缺少 workbook');
  assert.ok(text.indexOf('xl/styles.xml') >= 0, '缺少 styles');
  assert.ok(text.indexOf('xl/worksheets/sheet1.xml') >= 0, '缺少 sheet1');
});

t('中文与数字单元格写入正确类型', () => {
  const bytes = X.build({
    sheets: [{
      name: '成绩',
      rows: [['姓名', '得分'], ['张三', 95]]
    }]
  });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('<t xml:space="preserve">张三</t>') >= 0, '字符串应为 inlineStr');
  assert.ok(text.indexOf('<v>95</v>') >= 0, '数字应为数值单元格');
  assert.ok(text.indexOf('t="inlineStr"') >= 0);
});

t('多工作表生成多个 sheet XML', () => {
  const bytes = X.build({
    sheets: [
      { name: '明细', rows: [['姓名', '题号', '得分']] },
      { name: '汇总', rows: [['姓名', '总分'], ['张三', 95]] }
    ]
  });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('sheet1.xml') >= 0);
  assert.ok(text.indexOf('sheet2.xml') >= 0);
  assert.ok(text.indexOf('name="明细"') >= 0);
  assert.ok(text.indexOf('name="汇总"') >= 0);
});

t('工作表名去重与非法字符替换', () => {
  const bytes = X.build({
    sheets: [
      { name: 'a/b', rows: [] },
      { name: 'a?b', rows: [] }
    ]
  });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('a_b') >= 0, '斜杠应替换为下划线');
  // 两个名字规范化后都变成 a_b，第二个应被去重
  assert.ok(text.indexOf('a_b_2') >= 0, '重复工作表名应加后缀');
});

t('XML 特殊字符在单元格中被转义', () => {
  const bytes = X.build({ sheets: [{ name: 'T', rows: [['A&B'], ['<script>']] }] });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('A&amp;B') >= 0);
  assert.ok(text.indexOf('&lt;script&gt;') >= 0);
});

t('空单元格生成合法 XML（不留多余引号）', () => {
  const bytes = X.build({ sheets: [{ name: 'T', headerRows: 0, rows: [['张三', '', 5], ['', 'D2', 0]] }] });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('""/>') < 0, '不应出现多余的引号组合');
  assert.ok(text.indexOf('<c r="B1"/>') >= 0, '空字符串应是自闭合标签且无多余引号');
});

console.log('\n[登记表辅助]');
t('班级数字提取：多种写法', () => {
  assert.strictEqual(X.classNumber('5班'), 5);
  assert.strictEqual(X.classNumber('高三5班'), 5);
  assert.strictEqual(X.classNumber('高二（3）班'), 3);
  assert.strictEqual(X.classNumber('２班'), 2, '全角数字应识别');
  assert.strictEqual(X.classNumber('实验班'), '', '无数字留空');
});

t('题号转数值列号', () => {
  assert.strictEqual(X.qidToNumber('1'), 1);
  assert.strictEqual(X.qidToNumber('Q15'), 15);
  assert.strictEqual(X.qidToNumber('第16题'), 16);
  assert.strictEqual(X.qidToNumber('16（2）'), 16.2);
  assert.strictEqual(X.qidToNumber('16(2)'), 16.2);
  assert.strictEqual(X.qidToNumber('16②'), 16.2, '圈码小问');
  assert.strictEqual(X.qidToNumber('16.2'), 16.2, '已是小数写法');
  assert.strictEqual(X.qidToNumber(''), null);
});

t('grid 模式：细边框样式与居中、无冻结', () => {
  const bytes = X.build({ sheets: [{ name: 'Table', grid: true, rows: [['班级', '姓名'], [2, '张三']] }] });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('style="thin"') >= 0, '应含细边框定义');
  assert.ok(text.indexOf('horizontal="center"') >= 0, '应水平居中');
  assert.ok(text.indexOf('vertical="center"') >= 0, '应垂直居中');
  assert.ok(text.indexOf('name val="等线"') >= 0, '应为等线字体');
  assert.ok(text.indexOf('frozen') < 0, '登记表不应冻结窗格');
  assert.ok(text.indexOf('s="2"') >= 0, '单元格应使用网格样式');
});

console.log('\n[2.8.x 样式扩展]');
t('单元格对象 {v,s} 指定样式；普通值仍用默认样式', () => {
  const bytes = X.build({ sheets: [{ name: 'T', grid: true, rows: [[{ v: '长文本', s: 4 }, '普通', { v: 5, s: 2 }]] }] });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('<c r="A1" s="4" t="inlineStr">') >= 0, '指定样式生效');
  assert.ok(text.indexOf('<c r="B1" s="2" t="inlineStr">') >= 0, '普通值走 grid 默认');
  assert.ok(text.indexOf('<c r="C1" s="2"><v>5</v>') >= 0, '数字+样式');
});

t('rowHeights 写入 ht+customHeight，null 走默认', () => {
  const bytes = X.build({ sheets: [{ name: 'T', grid: true, rows: [['a'], ['b'], ['c']], rowHeights: [42, null, 20] }] });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('<row r="1" ht="42" customHeight="1">') >= 0);
  assert.ok(text.indexOf('<row r="2">') >= 0, 'null 行不设高');
  assert.ok(text.indexOf('<row r="3" ht="20" customHeight="1">') >= 0);
});

t('headerStyle：grid 表头行用独立样式', () => {
  const bytes = X.build({ sheets: [{ name: 'T', grid: true, headerRows: 1, headerStyle: 3, rows: [['列'], ['值']] }] });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('<c r="A1" s="3"') >= 0, '表头样式 3');
  assert.ok(text.indexOf('<c r="A2" s="2"') >= 0, '数据仍样式 2');
});

t('merges / filter / 双向冻结 XML 齐全且顺序合法', () => {
  const bytes = X.build({
    sheets: [{
      name: 'T', grid: true, headerRows: 1, headerStyle: 3, freezeX: 1, freezeY: 1,
      rows: [['a', 'b'], ['c', 'd']], merges: ['B1:C1'], filter: 'A1:B2'
    }]
  });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"') >= 0, '双向冻结窗格');
  assert.ok(text.indexOf('<autoFilter ref="A1:B2"/>') >= 0, '自动筛选');
  assert.ok(text.indexOf('<mergeCells count="1"><mergeCell ref="B1:C1"/></mergeCells>') >= 0, '合并单元格');
  assert.ok(text.indexOf('<autoFilter') < text.indexOf('<mergeCells'), 'CT_Worksheet 顺序：autoFilter 在 mergeCells 前');
  assert.ok(text.indexOf('</sheetData><autoFilter') >= 0, 'autoFilter 紧跟 sheetData');
});

t('样式表含表头加粗底色、长文本换行、左对齐样式', () => {
  const bytes = X.build({ sheets: [{ name: 'T', grid: true, rows: [['x']] }] });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('wrapText="1"') >= 0, '存在换行样式');
  assert.ok(text.indexOf('horizontal="left" vertical="top" wrapText="1"') >= 0, '长文本左上换行');
  assert.ok(text.indexOf('horizontal="left" vertical="center"') >= 0, '姓名左居中');
  assert.ok(text.indexOf('FFE8EFEA') >= 0, '表头底色');
});

t('页面设置：横向 + 缩放一页宽 + 页边距 + 手动分页符（顺序合法）', () => {
  const bytes = X.build({ sheets: [{
    name: 'T', grid: true, rows: [['a'], ['b']],
    page: { orientation: 'landscape', paperSize: 9, fitToWidth: 1, fitToHeight: 0, center: true,
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
    rowBreaks: [3, 6]
  }] });
  const text = Buffer.from(bytes).toString('utf8');
  assert.ok(text.indexOf('<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>') >= 0, 'fitToPage 写在 sheetPr');
  assert.ok(text.indexOf('orientation="landscape"') >= 0);
  assert.ok(text.indexOf('fitToWidth="1" fitToHeight="0"') >= 0);
  assert.ok(text.indexOf('<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>') >= 0);
  assert.ok(text.indexOf('<rowBreaks count="2" manualBreakCount="2"><brk id="3" max="16383" man="1"/><brk id="6" max="16383" man="1"/></rowBreaks>') >= 0);
  assert.ok(text.indexOf('</sheetData>') < text.indexOf('<pageMargins'));
  assert.ok(text.indexOf('<pageSetup') < text.indexOf('<rowBreaks'), 'CT_Worksheet 顺序：pageSetup 在 rowBreaks 前');
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
