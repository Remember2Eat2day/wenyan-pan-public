'use strict';

/**
 * 安装包校验：PE 头 / 体积 / SHA256 / app.asar 关键文件与源码逐字节一致。
 * 运行：node test/package-verify.js
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const asar = require('@electron/asar');

const ROOT = path.join(__dirname, '..');
// 产物文件名跟随 package.json 的 version（用户约定：每次打包递增版本号）
const VERSION = require(path.join(ROOT, 'package.json')).version;
const exe = path.join(ROOT, 'dist', `文砚判-Windows-${VERSION}-x64.exe`);
const asarPath = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar');
const KEY_FILES = [
  'public/app.js', 'public/index.html', 'public/styles.css', 'public/memory-store.js',
  'public/qid-context.js', 'public/annotator.js', 'public/omr.js', 'public/xlsx.js',
  'public/task-archive.js', 'public/vendor/pdfjs/pdf.min.mjs',
  'public/vendor/pdfjs/pdf.worker.min.mjs', 'public/vendor/pdfjs/LICENSE',
  'src/assistant.js', 'src/prompts.js', 'src/pipeline.js', 'src/grader.js',
  'src/llm.js', 'src/advice.js', 'src/omr-locate.js', 'src/omr-handwrite.js', 'src/ocr-local.js', 'src/presets.js',
  'server.js', 'electron/main.js', 'electron/preload.js', 'electron/archive.js'
];

// 本地 OCR 引擎（extraResources 投放到 resources/ocr，不在 asar 内）
const OCR_DIR = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'ocr');
const OCR_FILES = [
  'RapidOCR-json.exe',
  'models/ch_PP-OCRv4_det_infer.onnx',
  'models/rec_ch_PP-OCRv4_infer.onnx',
  'models/ch_ppocr_mobile_v2.0_cls_infer.onnx',
  'models/ppocr_keys_v1.txt'
];

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function same(a, b) {
  try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch (e) { return false; }
}

(async () => {
  if (!fs.existsSync(exe)) throw new Error('安装包不存在：' + exe);
  const buf = fs.readFileSync(exe);
  console.log('安装包:', path.relative(ROOT, exe));
  console.log('字节数:', buf.length.toLocaleString('en-US'));
  console.log('PE 头:', buf.slice(0, 2).toString('ascii'));
  console.log('SHA256:', sha256(buf));
  if (buf.slice(0, 2).toString('ascii') !== 'MZ') throw new Error('PE 头无效');

  if (!fs.existsSync(asarPath)) throw new Error('app.asar 不存在');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'wenyan-asar-'));
  asar.extractAll(asarPath, out);
  const bad = KEY_FILES.filter((rel) => !same(path.join(ROOT, rel), path.join(out, rel)));
  console.log('asar 关键文件:', KEY_FILES.length - bad.length + '/' + KEY_FILES.length, '逐字节一致');
  if (bad.length) throw new Error('不一致文件：' + bad.join(', '));

  // 本地 OCR 引擎：extraResources 投放到 resources/ocr（不在 asar 内），逐文件与源 vendor/ocr 比对
  const badOcr = OCR_FILES.filter((rel) => !same(path.join(ROOT, 'vendor', 'ocr', rel), path.join(OCR_DIR, rel)));
  console.log('OCR 引擎文件:', OCR_FILES.length - badOcr.length + '/' + OCR_FILES.length, '逐字节一致');
  if (badOcr.length) throw new Error('OCR 引擎不一致/缺失：' + badOcr.join(', '));

  console.log('\n安装包校验通过。');
})().catch((e) => { console.error('校验失败:', e.message); process.exit(1); });
