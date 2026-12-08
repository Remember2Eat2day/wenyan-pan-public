'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildZip, parseZip, crc32, normalizeEntryName } = require('../src/zip.js');

test('CRC32 标准向量', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xCBF43926);
});

test('往返：单文件', () => {
  const zip = buildZip([{ name: 'a.txt', data: Buffer.from('hello') }]);
  const out = parseZip(zip);
  assert.equal(out.get('a.txt').toString(), 'hello');
});

test('往返：中文文件名 + 嵌套目录 + 多文件', () => {
  const entries = [
    { name: 'manifest.json', data: Buffer.from('{"id":"T1"}') },
    { name: '原图/第1页.jpg', data: Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]) },
    { name: '原图/学生-张三.png', data: Buffer.alloc(1024, 7) },
    { name: '_package.json', data: Buffer.from('{"version":"1.2.3"}') }
  ];
  const out = parseZip(buildZip(entries));
  assert.equal(out.size, 4);
  assert.equal(out.get('原图/第1页.jpg').length, 4);
  assert.equal(out.get('原图/学生-张三.png')[500], 7);
  assert.equal(out.get('_package.json').toString(), '{"version":"1.2.3"}');
});

test('往返：空数据文件也保留', () => {
  const out = parseZip(buildZip([{ name: 'empty.bin', data: Buffer.alloc(0) }]));
  assert.equal(out.get('empty.bin').length, 0);
});

test('大文件（>1MB）往返一致', () => {
  const big = Buffer.alloc(1024 * 1024 + 37);
  for (let i = 0; i < big.length; i++) big[i] = i & 0xFF;
  const out = parseZip(buildZip([{ name: 'big.bin', data: big }]));
  assert.deepEqual(out.get('big.bin'), big);
});

test('CRC 被篡改时抛错', () => {
  const zip = Buffer.from(buildZip([{ name: 'x.txt', data: Buffer.from('abcd') }]));
  // 找到 local header 的数据起始处（30 + 文件名长度），改一个字节
  const nameLen = zip.readUInt16LE(26);
  zip[30 + nameLen] ^= 0xFF;
  assert.throws(() => parseZip(zip), /CRC/);
});

test('路径穿越被拒绝', () => {
  assert.throws(() => normalizeEntryName('../evil.txt'), /非法/);
  assert.throws(() => buildZip([{ name: 'a/../../b.txt', data: Buffer.from('x') }]), /非法/);
  assert.equal(normalizeEntryName('a\\b\\c.txt'), 'a/b/c.txt');
});

test('非 ZIP 数据抛错', () => {
  assert.throws(() => parseZip(Buffer.from('not a zip')), /过小|未找到/);
});
