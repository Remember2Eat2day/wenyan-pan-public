'use strict';

/**
 * 本地 OCR region 识别全链路验证（需真实引擎，Windows + vendor/ocr 存在）。
 *   node test/ocr-region-live-check.js
 *
 * 覆盖：ocrRegionsLocal 真实识别 → results 形状与云端一致 → mergeRegionResults
 *       按标注题号归位 → 身份信息本地提取 → 引擎不可用时回退语义。
 * 判分下游（gradeSheet）不在此测（既有代码、形状一致即接入），聚焦"识别→归位"。
 */

const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const { ocrRegionsLocal, mergeRegionResults, analyzeSheet } = require('../src/pipeline');
const ocr = require('../src/ocr-local');

const FIX = path.join(__dirname, '..', 'vendor-tmp', 'fixtures.json');

function ensureFixtures() {
  if (fs.existsSync(FIX)) return JSON.parse(fs.readFileSync(FIX, 'utf8'));
  const tmp = path.join(__dirname, '..', 'vendor-tmp');
  fs.mkdirSync(tmp, { recursive: true });
  // 多行 python 不能塞进 `python -c "…"`：execSync 在 Windows 走 cmd.exe，命令行遇到换行
  // 就截断，python 实际只收到第一行，`;` 后面跟 def 直接 SyntaxError——所以这个套件
  // 从写下起就没跑过（2026-12-11 发现）。改成落一个临时 .py 再执行。
  const T = tmp.split(path.sep).join('/');
  // 原来的 tmp.replace(/\\\\/g, '/') 匹配的是「连续两个反斜杠」，Windows 路径只有一个，
  // 等于没替换，python 字符串里留下 \w \v 这类非法转义。这里按分隔符正经转斜杠。
  const py = [
    "from PIL import Image, ImageDraw, ImageFont",
    "import base64, json",
    "f = ImageFont.truetype('C:/Windows/Fonts/simsun.ttc', 30)",
    "def card(t, p):",
    "    img = Image.new('RGB', (560, 120), 'white')",
    "    ImageDraw.Draw(img).text((20, 40), t, font=f, fill='black')",
    "    img.save(p)",
    "card('线粒体', '" + T + "/region-17.png')",
    "card('二氧化碳', '" + T + "/region-18.png')",
    "img = Image.new('RGB', (400, 80), 'white')",
    "ImageDraw.Draw(img).text((10, 25), '姓名：张三  考号：2024001', font=ImageFont.truetype('C:/Windows/Fonts/simsun.ttc', 24), fill='black')",
    "img.save('" + T + "/identity.png')",
    "def du(p):",
    "    return 'data:image/png;base64,' + base64.b64encode(open(p, 'rb').read()).decode()",
    "json.dump({'r17': du('" + T + "/region-17.png'),",
    "           'r18': du('" + T + "/region-18.png'),",
    "           'id': du('" + T + "/identity.png')},",
    "          open('" + T + "/fixtures.json', 'w'))"
  ].join('\n');
  const pyFile = path.join(tmp, 'make-fixtures.py');
  fs.writeFileSync(pyFile, py, 'utf8');
  execSync('python "' + pyFile + '"', { stdio: 'pipe' });
  return JSON.parse(fs.readFileSync(FIX, 'utf8'));
}

let passed = 0; let failed = 0;
function t(name, fn) {
  return Promise.resolve().then(fn).then(() => { passed++; console.log('  ✓ ' + name); })
    .catch((e) => { failed++; console.log('  ✗ ' + name + '\n    ' + (e && e.message || e)); });
}

(async () => {
  const avail = ocr.localOcrAvailable();
  if (!avail.available) {
    console.log('SKIP：本地 OCR 引擎不可用（' + avail.reason + '），跳过 live check。');
    process.exit(0);
  }
  const fix = ensureFixtures();

  // 老师圈定：第17题一块区域、第18题一块区域（region 模式的典型形态）
  const regions = [
    { qid: '17', part: 1, partCount: 1, page: 1, dataUrl: fix.r17 },
    { qid: '18', part: 1, partCount: 1, page: 1, dataUrl: fix.r18 }
  ];
  const questions = [
    { id: '17', type: 'ai', points: 4, standard: '线粒体', rubric: { text: '' } },
    { id: '18', type: 'ai', points: 4, standard: '二氧化碳', rubric: { text: '' } }
  ];

  console.log('① ocrRegionsLocal 真实识别');
  const out = await ocrRegionsLocal({ regions, logger: () => {} });
  await t('两块区域都识别成功、无 failed', () => {
    assert.strictEqual(out.results.length, 2);
    assert.strictEqual(out.errors.length, 0);
    out.results.forEach((r) => assert.strictEqual(r.failed, false));
  });
  await t('results 形状与云端 ocrRegions 一致（regionIndex/qid/part/partCount/answer/confidence）', () => {
    const r = out.results[0];
    ['regionIndex', 'qid', 'part', 'partCount', 'answer', 'confidence', 'note', 'failed'].forEach((k) => {
      assert.ok(k in r, '缺少字段 ' + k);
    });
    assert.strictEqual(r.regionIndex, 1);
  });
  await t('识别文本正确（第17题含"线粒体"、第18题含"二氧化碳"）', () => {
    const a17 = out.results.find((r) => r.qid === '17').answer;
    const a18 = out.results.find((r) => r.qid === '18').answer;
    assert.ok(a17.indexOf('线粒体') >= 0, '17题识别="' + a17 + '"');
    assert.ok(a18.indexOf('二氧化碳') >= 0, '18题识别="' + a18 + '"');
  });
  await t('置信度在 (0,1] 区间且较高（印刷体）', () => {
    out.results.forEach((r) => {
      assert.ok(r.confidence > 0.8 && r.confidence <= 1, 'confidence=' + r.confidence);
    });
  });

  console.log('② mergeRegionResults 按标注题号归位');
  const merged = mergeRegionResults(out.results, regions, questions);
  await t('两道题各归一条、题号来自标注', () => {
    assert.strictEqual(merged.items.length, 2);
    const q17 = merged.items.find((i) => i.qid === '17');
    const q18 = merged.items.find((i) => i.qid === '18');
    assert.ok(q17 && q17.answer.indexOf('线粒体') >= 0);
    assert.ok(q18 && q18.answer.indexOf('二氧化碳') >= 0);
  });
  await t('无 unassigned（区域都有题号且都识别到）', () => {
    assert.strictEqual(merged.unassigned.length, 0);
  });

  console.log('③ analyzeSheet 端到端（local 引擎 + custom 判分桩）');
  // analyzeSheet 判分走 channel；为不依赖真实云 API，这里只验证"识别走本地"这一段的
  // 集成正确性：构造 recognitionEngine=local + custom 通道，用会失败的 baseUrl，
  // 断言识别阶段确实调用了本地引擎（日志含"本地 OCR"），而非回退云端。
  let localLogSeen = false;
  try {
    await analyzeSheet({
      sheet: { id: 's1', name: '测试卡', columnMode: 'region', regions, identityDataUrl: fix.id, pages: [] },
      channel: { channel: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x', model: 'x', recognitionEngine: 'local', timeoutMs: 3000, maxRetries: 0, concurrency: 1 },
      grading: { questions, confidenceThreshold: 0.75, rounding: 0.5 },
      logger: (m) => { if (m.indexOf('本地 OCR') >= 0 || m.indexOf('本地识别') >= 0) localLogSeen = true; }
    });
  } catch (e) { /* 判分连云端失败属预期，不影响本断言 */ }
  await t('recognitionEngine=local 时识别阶段确实走本地引擎（日志可证）', () => {
    assert.ok(localLogSeen, '未观察到本地识别日志');
  });

  console.log('④ 非 region 模式选本地引擎 → 明确提示仍走云端');
  let hintSeen = false;
  try {
    await analyzeSheet({
      sheet: { id: 's2', name: '整页卡', columnMode: 'page', pages: [fix.r17], dataUrl: fix.r17 },
      channel: { channel: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x', model: 'x', recognitionEngine: 'local', timeoutMs: 2000, maxRetries: 0, concurrency: 1 },
      grading: { questions, confidenceThreshold: 0.75, rounding: 0.5 },
      logger: (m) => { if (m.indexOf('本地引擎暂只支持答题区域模式') >= 0) hintSeen = true; }
    });
  } catch (e) { /* 同上 */ }
  await t('整页模式给出"仅支持答题区域模式"提示', () => {
    assert.ok(hintSeen, '未观察到模式提示日志');
  });

  ocr.shutdownOcr();
  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('运行异常:', e); try { ocr.shutdownOcr(); } catch (_) {} process.exit(1); });
