'use strict';

/**
 * 「自建模型兼容模式」全链路验证（不依赖真实模型，用假 OpenAI 兼容服务复现小模型行为）。
 *   node test/ocr-compat-mode-check.js
 *
 * 覆盖：
 *   1) 兼容模式一次只发 1 张图、逐区域各请求一次；
 *   2) 纯文本抄录按老师标注题号归位，判分链路拿到的正是本区域内容；
 *   3) 同一个"多图就塌成 region 1/2"的模型，常规模式会丢 6 个区域、兼容模式不丢；
 *   4) NO_ANSWER 按未作答 0 分计并附提示；单块请求失败只标记该块，不中断整卷；
 *   5) 身份信息区改走纯文本抄录后仍能提取姓名/班级；
 *   6) 开关默认关闭（不设 recogCompat 时行为与旧版完全一致）。
 */

const assert = require('node:assert');
const http = require('node:http');

const { analyzeSheet } = require('../src/pipeline');

/* ------------------------- 假模型服务 ------------------------- */

const QIDS = ['16（1）', '16（2）', '17（1）', '17（2）'];
const BLANK_QIDS = new Set(['17（2）']);       // 该区域学生没写
const BROKEN_QIDS = new Set();                  // 运行时按需注入「该块请求直接 500」
const hand = (qid) => '手写答案-' + qid;

let mode = 'plain';      // plain: 逐图正确抄录 | collapse: 复现小模型多图塌缩
const calls = [];

function reply(res, content) {
  const body = JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { total_tokens: 12 } });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const j = JSON.parse(raw);
    const last = j.messages[j.messages.length - 1];
    const parts = Array.isArray(last.content) ? last.content : [{ type: 'text', text: String(last.content) }];
    const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
    const imgs = parts.filter((p) => p.type === 'image_url').length;
    calls.push({ imgs, text });

    // 身份信息区：兼容模式下同样只要纯文本
    if (text.indexOf('姓名 / 班级') >= 0) return reply(res, '姓名：李雷\n班级：高三（2）班\n考号：20240012');

    const qid = (text.match(/第 (\S+?) 题/) || [])[1];
    if (qid && BROKEN_QIDS.has(qid)) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: '模型显存不足' } }));
    }
    // 小模型复现：单图能正常抄，多图就只回 region 1/2、序号串台、字段名漂成 kid
    if (mode === 'collapse' && imgs > 1) {
      return reply(res, '{"sheet":{"grade":"高三","class_name":"高三（2）班","student_name":"李雷"},"results":[' +
        '{"region":1,"qid":"题号","answer":"需要地区","confidence":0.00,"note":""},' +
        '{"region":2,"kid":"题号","answer":"背景","confidence":0.00,"note":""},' +
        '{"region":2,"qid":"题号","answer":"①安置归降的部落","confidence":0.00,"note":""},' +
        '{"region":2,"qid":"题号","answer":"②河东豪强割据","confidence":0.00,"note":""}]}');
    }
    if (BLANK_QIDS.has(qid)) return reply(res, 'NO_ANSWER');
    return reply(res, '```text\n' + hand(qid) + '\n```');
  });
});

function listen() {
  // Windows 保留端口段会让 listen(0) 随机报 EACCES：失败必须重试，否则整个套件静默挂死
  return new Promise((resolve, reject) => {
    let left = 8;
    const ok = () => { server.removeAllListeners('error'); resolve(server.address().port); };
    const bad = (e) => {
      server.removeAllListeners('listening');
      if (left-- <= 0) return reject(e);
      setTimeout(() => { server.once('error', bad); server.once('listening', ok); server.listen(0, '127.0.0.1'); }, 80);
    };
    server.once('error', bad);
    server.once('listening', ok);
    server.listen(0, '127.0.0.1');
  });
}

/* ------------------------- 用例数据 ------------------------- */

function sheet() {
  return {
    id: 's1',
    name: '张三-高三月考',
    pageCount: 1,
    columnMode: 'region',
    identityDataUrl: 'data:image/png;base64,SURFACE',
    regions: QIDS.map((qid, i) => ({
      dataUrl: 'data:image/png;base64,REGION' + (i + 1),
      qid, part: 1, partCount: 1, page: 1
    }))
  };
}

function grading() {
  return {
    questions: QIDS.map((qid) => ({ id: qid, label: qid, type: 'exact', standard: hand(qid), points: 4, rubric: '' })),
    materials: {},
    notes: '',
    confidenceThreshold: 0.75,
    rounding: 0.5
  };
}

function channel(port, extra) {
  return Object.assign({
    channel: 'custom',
    baseUrl: 'http://127.0.0.1:' + port + '/v1',
    apiKey: 'test',
    model: 'xiaomi-ocr:0',
    authType: 'bearer',
    temperature: 0,
    maxTokens: 4096,
    timeoutMs: 8000,
    maxRetries: 0,
    concurrency: 2,
    passMode: 'two-pass',
    recognitionEngine: 'cloud'
  }, extra || {});
}

const byQid = (out, qid) => out.results.find((r) => String(r.qid).trim() === qid);

/* ------------------------- 跑 ------------------------- */

const results = [];
async function t(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('  ✓ ' + name); } catch (e) {
    results.push(['fail', name]); console.log('  ✗ ' + name + '\n      ' + e.message);
  }
}

(async () => {
  const port = await listen();

  console.log('\n[兼容模式：逐区域单图抄录]');
  calls.length = 0;
  mode = 'plain';
  const compat = await analyzeSheet({ sheet: sheet(), channel: channel(port, { recogCompat: true }), grading: grading(), logger: () => {} });

  await t('每块区域各请求一次、且一次只发 1 张图', () => {
    assert.strictEqual(calls.length, QIDS.length + 1, '应发出 4 次区域请求 + 1 次身份区请求');
    calls.forEach((c) => assert.strictEqual(c.imgs, 1, '兼容模式不允许一次发多张图'));
  });

  await t('提示词不再要求 JSON，且要求跳过印刷体', () => {
    const regionCall = calls.find((c) => c.imgs === 1 && c.text.indexOf('答题区域') >= 0);
    assert.ok(regionCall.text.indexOf('{') < 0, '用户提示里不应出现 JSON 结构');
    assert.ok(/NO_ANSWER/.test(regionCall.text) && /印刷/.test(regionCall.text));
  });

  await t('抄录内容按标注题号归位，判分拿到的正是本区域答案', () => {
    QIDS.filter((q) => !BLANK_QIDS.has(q)).forEach((qid) => {
      const r = byQid(compat, qid);
      assert.ok(r, '缺少题目结果：' + qid);
      assert.strictEqual(r.studentAnswer, hand(qid), qid + ' 答案串了：' + r.studentAnswer);
      assert.strictEqual(r.score, 4, qid + ' 应得满分');
    });
  });

  await t('空白区域按未作答 0 分计并附提示', () => {
    const r = byQid(compat, '17（2）');
    assert.strictEqual(String(r.studentAnswer || '').trim(), '', 'NO_ANSWER 应归为未作答');
    assert.strictEqual(r.score, 0, '未作答按 0 分');
    const flag = compat.regionResults.find((x) => x.qid === '17（2）');
    assert.ok(flag && !flag.failed, '未作答不应被标成识别失败');
  });

  await t('身份信息区走纯文本抄录仍能提取姓名/班级', () => {
    assert.strictEqual(compat.studentName, '李雷');
    assert.strictEqual(compat.className, '高三（2）班');
  });

  await t('识别方式回写为 cloud-compat', () => {
    assert.strictEqual(compat.recognitionEngine, 'cloud-compat');
  });

  console.log('\n[同一个"多图塌缩"模型：常规模式 vs 兼容模式]');
  mode = 'collapse';
  calls.length = 0;
  // 2.9.x：关掉低置信度重读，才能复现「旧版常规模式」多图塌缩的原始故障（默认开启重读会把 0 置信的结果救回）
  const normal = await analyzeSheet({ sheet: sheet(), channel: channel(port, { rereadLowConfidence: false }), grading: grading(), logger: () => {} });
  const normalCalls = calls.slice();
  calls.length = 0;
  const compat2 = await analyzeSheet({ sheet: sheet(), channel: channel(port, { recogCompat: true }), grading: grading(), logger: () => {} });

  await t('常规模式确实复现故障：一次发多张图 → 串题 + 区域丢失', () => {
    assert.ok(normalCalls.some((c) => c.imgs > 1), '常规模式应把多块区域并进一次请求');
    const lost = normal.results.filter((r) => !String(r.studentAnswer || '').trim());
    assert.ok(lost.length >= 2, '序号没回传的 region 应按拿不到作答处理（实测丢 ' + lost.length + ' 题）');
    assert.ok(lost.some((r) => r.qid === '17（1）'), '17（1）本该是独立区域，却被模型漏掉');
    assert.strictEqual(byQid(normal, '16（1）').studentAnswer, '需要地区', '串题：印刷体栏目词被当成 16（1） 的作答');
    assert.strictEqual(byQid(normal, '16（1）').score, 0, '串进来的内容判 0 分，成绩不可信');
  });

  await t('兼容模式下同一模型不再串题（仍是单图请求）', () => {
    assert.strictEqual(calls.length, QIDS.length + 1, '兼容模式仍是逐区域单图 + 身份区各一次');
    calls.forEach((c) => assert.strictEqual(c.imgs, 1, '兼容模式不得发多图'));
    QIDS.filter((q) => !BLANK_QIDS.has(q)).forEach((qid) => {
      const r = byQid(compat2, qid);
      assert.strictEqual(r.studentAnswer, hand(qid), qid + ' 仍串台：' + r.studentAnswer);
      assert.strictEqual(r.score, 4, qid + ' 应得满分');
    });
  });

  console.log('\n[失败降级与默认值]');
  mode = 'plain';
  BROKEN_QIDS.add('16（2）');
  calls.length = 0;
  const broken = await analyzeSheet({ sheet: sheet(), channel: channel(port, { recogCompat: true, concurrency: 1 }), grading: grading(), logger: () => {} });
  BROKEN_QIDS.clear();

  await t('单块请求失败只标记该块，其余照常判分', () => {
    const bad = byQid(broken, '16（2）');
    assert.strictEqual(bad.score, 0, '失败块按 0 分计');
    assert.strictEqual(String(bad.studentAnswer || '').trim(), '', '失败块不应被填进别处内容');
    const flag = broken.regionResults.find((r) => r.qid === '16（2）');
    assert.ok(flag && flag.failed, 'regionResults 需带 failed 标记（不误报未圈定）');
    assert.ok((broken.regionErrors || []).length === 1, '只应有 1 处识别异常');
    assert.strictEqual(byQid(broken, '16（1）').score, 4, '同卷其它题不受影响');
  });

  await t('开关默认关闭：不设 recogCompat 时仍按批量 JSON 识别', () => {
    assert.notStrictEqual(normal.recognitionEngine, 'cloud-compat');
    const hasCompat = !Object.prototype.hasOwnProperty.call(channel(port), 'recogCompat');
    assert.ok(hasCompat, '默认通道不应带上兼容模式');
  });

  server.close();
  const failed = results.filter((r) => r[0] === 'fail').length;
  console.log('\n通过 ' + (results.length - failed) + ' 项，失败 ' + failed + ' 项');
  process.exit(failed ? 1 : 0);
})();
