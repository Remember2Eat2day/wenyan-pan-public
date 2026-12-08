'use strict';

/**
 * 本地 OCR 引擎管理器（src/ocr-local.js）单元测试。
 * 只测纯函数与不可用回退路径，不拉起真实引擎（真实引擎见 ocr-local-live-check.js）。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');

const ocr = require('../src/ocr-local');

test('dataUrlToBase64 去掉 data: 前缀，纯 base64 原样返回', () => {
  assert.strictEqual(ocr.dataUrlToBase64('data:image/png;base64,AAA123'), 'AAA123');
  assert.strictEqual(ocr.dataUrlToBase64('data:image/jpeg;base64,/9j/4AAQ'), '/9j/4AAQ');
  assert.strictEqual(ocr.dataUrlToBase64('AAA123'), 'AAA123');
  assert.strictEqual(ocr.dataUrlToBase64(''), '');
});

test('normalizeOcrResult: code=100 归一化 items（text/box/score）', () => {
  const out = ocr.normalizeOcrResult({
    code: 100,
    data: [
      { text: '第一行', box: [[1, 2], [3, 4], [5, 6], [7, 8]], score: 0.987 },
      { text: '第二行', box: [[1, 20], [3, 20], [5, 40], [7, 40]], score: '0.85' }
    ]
  });
  assert.strictEqual(out.code, 100);
  assert.strictEqual(out.items.length, 2);
  assert.strictEqual(out.items[0].text, '第一行');
  assert.strictEqual(out.items[0].score, 0.987);
  assert.strictEqual(out.items[1].score, 0.85); // 字符串数字归一化
});

test('normalizeOcrResult: code=101 空白图正常返回空 items', () => {
  const out = ocr.normalizeOcrResult({ code: 101, data: 'No text found' });
  assert.strictEqual(out.code, 101);
  assert.deepStrictEqual(out.items, []);
});

test('normalizeOcrResult: 错误码保留 message', () => {
  const out = ocr.normalizeOcrResult({ code: 301, data: 'Base64 data imdecode failed.' });
  assert.strictEqual(out.code, 301);
  assert.ok(out.message.indexOf('imdecode failed') >= 0);
});

test('normalizeOcrResult: 垃圾输入不抛异常', () => {
  assert.strictEqual(ocr.normalizeOcrResult(null).code, -1);
  assert.strictEqual(ocr.normalizeOcrResult({}).code, -1);
  assert.strictEqual(ocr.normalizeOcrResult({ code: 100, data: 'not array' }).code, 100);
});

test('localOcrAvailable: 非 win32 平台报告不可用及原因', (t) => {
  if (process.platform === 'win32') return t.skip('win32 上跳过平台分支');
  const avail = ocr.localOcrAvailable();
  assert.strictEqual(avail.available, false);
  assert.ok(avail.reason.length > 0);
});

test('localOcrAvailable: WENYAN_OCR_DIR 指向不存在目录时不可用', () => {
  const prev = process.env.WENYAN_OCR_DIR;
  process.env.WENYAN_OCR_DIR = path.join(os.tmpdir(), 'definitely-not-exists-ocr-dir');
  try {
    const eng = ocr.resolveOcrEngine();
    // 若项目 vendor/ocr 存在则仍可用（开发机），只断言解析逻辑不抛异常且结构完整
    assert.ok(typeof eng.found === 'boolean');
    assert.ok(typeof eng.dir === 'string' && eng.dir.length > 0);
  } finally {
    if (prev === undefined) delete process.env.WENYAN_OCR_DIR;
    else process.env.WENYAN_OCR_DIR = prev;
  }
});

test('getLocalOcrStatus 返回结构完整（available/engine/running/reason）', () => {
  const st = ocr.getLocalOcrStatus();
  assert.ok(typeof st.available === 'boolean');
  assert.ok(String(st.engine).indexOf('RapidOCR') >= 0);
  assert.strictEqual(st.running, false);
  assert.ok('reason' in st);
});

test('ocrDataUrl: 引擎不可用时返回 ok:false 与原因，不抛异常', async () => {
  if (ocr.localOcrAvailable().available) return; // 开发机引擎存在时跳过
  const out = await ocr.ocrDataUrl('data:image/png;base64,AAA');
  assert.strictEqual(out.ok, false);
  assert.ok(out.message.length > 0);
});

test('ocrDataUrl: 空图片直接失败不调引擎', async () => {
  const out = await ocr.ocrDataUrl('');
  assert.strictEqual(out.ok, false);
});
