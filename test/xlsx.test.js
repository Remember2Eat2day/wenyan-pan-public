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

console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
