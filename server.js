'use strict';

/**
 * 文砚判 · 本地服务
 *
 * 零第三方依赖（仅 Node 内置模块），启动：node server.js [--port 5188] [--host 127.0.0.1]
 *
 * 路由：
 *   GET  /                    前端工作台
 *   GET  /api/health          健康检查
 *   GET  /api/presets         默认评分规则与示例题库
 *   POST /api/test-model      大模型通道连通性测试
 *   POST /api/analyze         批量阅卷（SSE 流式返回进度与结果）
 *   POST /api/reference       参考答案原文 → 评分细则 + 标准答案（题号族匹配）
 *   GET  /api/align-status    自动对齐引擎与模板状态
 *   GET  /api/align/template  读取空白模板图
 *   POST /api/align/template  上传空白模板图
 *   DELETE /api/align/template 删除空白模板图
 *   POST /api/align           批量对齐学生卡（OpenCV ECC，失败降级原图）
 *   POST /api/omr-locate      视觉模型定位机读卡选项框坐标
 *   POST /api/omr-handwrite   视觉模型整块识别手写答案表（题号 → 字母）
 *   POST /api/qid-detect      视觉模型识别框选题号区域的题号
 *   POST /api/assistant-chat  文砚阅卷助手对话（理解需求 / 抽取信息 / 记忆建议）
 *   POST /api/advice          生成某学生的整体教师建议（≤100 字纯文本）
 *   POST /api/rubric-review   让当前接入的模型读一遍评分细则，回报它自己无法确定给分的地方
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const { analyzeSheet, recognitionChannel, parseQuestionChannelRules } = require('./src/pipeline');
const { testConnection, LlmError } = require('./src/llm');
const { DEFAULT_CHANNEL, DEFAULT_GRADING, DEFAULT_ALIGN, RUBRIC_SAMPLES, normalizeScope } = require('./src/presets');
const { generateReferenceRubrics } = require('./src/reference');
const { locateOmrBoxes } = require('./src/omr-locate');
const { recognizeHandTable } = require('./src/omr-handwrite');
const { detectQids, demoDetectQids } = require('./src/qid-detect');
const { assistantChat, demoAssistantChat, filterParsedToQuestions } = require('./src/assistant');
const { generateAdvice, demoAdvice } = require('./src/advice');
const { reviewRubric } = require('./src/rubric-review');
const { generateKnowledgeTags } = require('./src/knowledge');
const { getLocalOcrStatus, shutdownOcr } = require('./src/ocr-local');
const {
  getAlignStatus, saveTemplate, loadTemplate, deleteTemplate, alignDataUrls
} = require('./src/align');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DIST_DIR = (process.env.NODE_ENV==='test' && process.env.WENYAN_TEST_DIST) || path.join(ROOT, 'dist');
const VERSION = require('./package.json').version;
// 安装包文件名白名单：只允许下载正式产物，杜绝目录穿越与任意文件读取
const INSTALLER_RE = /^文砚判-Windows-(\d+\.\d+\.\d+)-x64\.exe$/;
const MAX_BODY_BYTES = 80 * 1024 * 1024; // 单次请求体上限 80MB（Base64 图片）

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json'
};

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') out.port = Number(argv[++i]);
    else if (a === '--host') out.host = argv[++i];
    else if (a === '--verbose' || a === '-v') out.verbose = true;
  }
  return out;
}
const ARGS = parseArgs(process.argv);
// 运行时配置：可由 start(options) 覆盖（Electron 主进程会用 0 端口动态分配）。
const RUNTIME = {
  port: Number(process.env.PORT || ARGS.port || 5188),
  host: process.env.HOST || ARGS.host || '127.0.0.1',
  verbose: !!ARGS.verbose || process.env.VERBOSE === '1'
};

function log(...args) {
  if (RUNTIME.verbose) console.log('[server]', ...args);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      if (tooLarge) return; // 已超限：丢弃后续数据，不再累积，避免内存继续增长
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        const mb = Math.round(MAX_BODY_BYTES / 1024 / 1024);
        // 关键修复：不要 req.destroy()！它会立刻掐断连接，导致路由层的 413 响应发不出去，
        // 前端只能看到含糊的「连接中断」。这里只 reject，让上层 sendJson(413) 送达，
        // 同时把剩余数据 drain 掉（不解析、不累积），连接自然结束。
        reject(Object.assign(
          new Error(`请求体超过 ${mb}MB 上限，请减少单次阅卷份数（程序会自动分批）或压缩图片`),
          { code: 'PAYLOAD_TOO_LARGE' }
        ));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return; // 已 reject，忽略
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'BAD_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

/** 静态资源服务（带目录穿越防护）。 */
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = decodeURIComponent(rel);
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  // 前缀必须闭合到分隔符：只比 PUBLIC_DIR 的话，与 public 同级的 public-x 之类目录也算通过。
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ------------------------------ SSE 批量阅卷 ------------------------------ */

function sseSend(res, event, data) {
  // 客户端断开后 res 可能已结束，此时再 write 会抛 ERR_STREAM_WRITE_AFTER_END。
  if (res.destroyed || res.writableEnded) return;
  try {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  } catch (_) {
    // 连接已断开：忽略，取消逻辑由 res.close 处理。
  }
}

/**
 * 接口配置类错误：同一配置下整批都注定失败（缺 Key、鉴权失败、额度不足、
 * 模型名/地址错误等）。遇到这类错误必须中断整批，不能把每份答卷都记成
 * 0 分后仍显示“阅卷完成”。
 * 反过来说，只在这里放「换一份就可能成功」以外的码：内容审查拒绝（CONTENT_FILTERED）
 * 与上下文超长（CONTEXT_TOO_LONG）是单卷属性，加进来会让一份坏卷中止整批、续跑再撞同一堵墙。
 */
const CHANNEL_FATAL_CODES = new Set(['CONFIG_MISSING', 'CONFIG_INVALID', 'AUTH_FAILED', 'QUOTA_EXCEEDED', 'TPM_EXCEEDED', 'BAD_REQUEST']);

/** 自定义接口开跑前的必填项检查；合格返回空串。演示通道不做校验。 */
function channelConfigProblem(channel) {
  if (!channel || channel.channel !== 'custom') return '';
  const missing = [];
  if (!String(channel.baseUrl || '').trim() && !String(channel.endpoint || '').trim()) missing.push('接口地址');
  if (!String(channel.model || '').trim()) missing.push('模型名称');
  if ((channel.authType || 'bearer') !== 'none' && !String(channel.apiKey || '').trim()) missing.push('API Key');
  if (missing.length) return '接口配置不完整（缺少' + missing.join('、') + '）';
  try {
    if (String(channel.extraHeaders || '').trim()) {
      const v = JSON.parse(channel.extraHeaders);
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('bad');
    }
  } catch (_) { return '接口配置有误：附加请求头不是合法的 JSON 对象'; }
  try {
    if (String(channel.extraBody || '').trim()) {
      const v = JSON.parse(channel.extraBody);
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('bad');
    }
  } catch (_) { return '接口配置有误：附加请求体参数不是合法的 JSON 对象'; }
  return '';
}

/** 连通性测试的单条通道：把成功与失败都收敛成同一种结果对象，便于两条通道并列报告。 */
async function pingModel(ch) {
  try {
    const out = await testConnection(ch, (m) => log(m));
    return { ok: true, sample: out.sample, usage: out.usage };
  } catch (err) {
    const code = err instanceof LlmError ? err.code : 'INTERNAL';
    return { ok: false, code, message: err.message, details: err.details || {} };
  }
}

async function runBatch(req, res, body) {
  // P0 加固：sheets 里若混入 null / 非对象 / 无 id 的元素，worker 读 sheet.id 会抛错，
  // 使 Promise.all 拒绝且永远不发 done 事件（前端进度条卡死）。这里在入参处就把
  // 非法元素替换成显式的无效条目，交给 worker 转成 error 结果，保证整批能走完。
  const rawSheets = Array.isArray(body.sheets) ? body.sheets : [];
  const sheets = rawSheets.map((s, i) => {
    if (s && typeof s === 'object' && s.id !== undefined && s.id !== null) return s;
    return { id: '__invalid_sheet_' + i, name: '（无效的答题卡条目）', __invalid: true };
  });
  const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
  const grading = { ...DEFAULT_GRADING, ...(body.grading || {}) };
  // 学科/学段会被拼进模型提示词：只认白名单，伪造值一律归为未选择（1.2.26）
  const scope = normalizeScope(grading);
  grading.subject = scope.subject;
  grading.stage = scope.stage;
  // 分批提交元信息：前端把大批次拆成多份串行提交，这里用它们拼出全局进度。
  const batch = (body.batch && typeof body.batch === 'object') ? body.batch : {};
  const batchIndex = Math.max(0, Math.round(Number(batch.index) || 0));
  const batchCount = Math.max(1, Math.round(Number(batch.count) || 1));
  const batchTotal = Math.max(sheets.length, Math.round(Number(batch.total) || 0));
  const doneOffset = Math.max(0, Math.round(Number(batch.doneOffset) || 0));
  grading.questions = Array.isArray(body.grading && body.grading.questions)
    ? body.grading.questions
    : DEFAULT_GRADING.questions;
  // 按题号指定判分接入（1.3.1）：服务端只认白名单字段，越界项一律丢弃，
  // 绝不让请求体把 passMode / 并发 / 识别引擎塞进按题通道。
  grading.questionChannels = parseQuestionChannelRules(body.grading && body.grading.questionChannels);
  // 本批共享：记录已确认连不通的指定接入，后续答卷不再逐份重复失败请求。
  const qchState = { dead: new Set() };

  if (!sheets.length) {
    sendJson(res, 400, { error: { code: 'NO_SHEETS', message: '未提交任何答题卡' } });
    return;
  }
  if (!grading.questions.length) {
    sendJson(res, 400, { error: { code: 'NO_RULES', message: '未配置评分规则（题目与标准答案）' } });
    return;
  }
  // 自定义接口配置不完整时直接拒绝开跑：不推流、不记 0 分、不留下“已完成”假象。
  const configProblem = channelConfigProblem(channel);
  if (configProblem) {
    sendJson(res, 400, {
      error: {
        code: 'CONFIG_MISSING',
        message: configProblem + '。请到「全局设置 → 大模型接口接入」补全并点「测试连接」，成功后再阅卷。',
        fatal: true
      }
    });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(': connected\n\n');

  const total = batchTotal; // 全局份数（分批时为本批次之前已完成的 + 本批次 + 后续批次的合计）
  const concurrency = Math.max(1, Math.min(Number(channel.concurrency) || 2, 8));
  let done = doneOffset; // 从全局已完成数起算
  const lastBatch = batchIndex >= batchCount - 1;
  let aborted = false;
  // 接口配置类错误（Key 错、额度不足等）：记录首个原因并中断整批，
  // 不把剩余答卷逐份记 0 分，也不让前端显示“阅卷完成”。
  let fatal = null;
  // 用户停止阅卷：前端 abort 掉 fetch → 服务端响应流关闭 → 中止所有在途模型请求（真正停止计费）。
  // 注意：Node 16+ 中 req.close 在「请求体读完」时就已触发，早于这里的监听器注册，
  // 客户端真正断开时不会再触发 req.close，只有 res.close 会触发。因此必须监听 res.close。
  const abortController = new AbortController();
  const abortAll = () => {
    // 正常写完响应后 res 也会 close，那种情况不算用户中止。
    if (aborted || res.writableEnded) return;
    aborted = true;
    abortController.abort();
  };
  res.on('close', abortAll);
  // 兜底：请求流自身异常终止（如底层连接被直接销毁）时也停止计费。
  req.on('aborted', abortAll);

  sseSend(res, 'start', {
    total, concurrency, channel: channel.channel, model: channel.model || '',
    batchIndex, batchCount, batchSize: sheets.length, lastBatch
  });

  const queue = sheets.slice();
  const workers = [];
  for (let w = 0; w < concurrency; w++) {
    workers.push(
      (async () => {
        while (queue.length && !aborted) {
          const sheet = queue.shift();
          // sheet.id / name 的读取也放进安全路径：即便有漏网的畸形条目，
          // 也不能在 try 外抛错中断 worker（那样会丢掉 done 事件）。
          let sid, sname;
          try { sid = sheet.id; sname = sheet.name; }
          catch (_) { sid = '__invalid_sheet__'; sname = '（无效条目）'; }
          sseSend(res, 'sheet-start', { sheetId: sid, name: sname, done, total });
          let result;
          try {
            if (sheet.__invalid) {
              result = { status: 'error', reason: '答题卡条目数据无效（缺少有效 id），已按 0 分计', items: [] };
            } else {
              const measured = await require("./src/scheduler").runMeasured(() => analyzeSheet({
                sheet,
                channel,
                grading,
                qchState,
                signal: abortController.signal,
                logger: (m) => sseSend(res, 'log', { sheetId: sid, message: m })
              }));
              result = measured.result;
              result.usage = measured.usage;
            }
          } catch (e) {
            // 取消信号触发的中止是预期行为，不算失败；其它异常转成结果，避免 worker 崩溃。
            if (aborted || (e && (e.name === 'AbortError' || e.code === 'ABORTED'))) break;
            result = { status: 'error', reason: '识别失败：' + (e && e.message ? e.message : String(e)), items: [] };
          }
          if (!aborted && result && result.status === 'error' && channel.channel === 'custom'
            && result.error && CHANNEL_FATAL_CODES.has(result.error.code)) {
            // 配置类错误对整批都成立：记下原因、中止在途请求，且不推送这份的 0 分结果。
            fatal = { code: result.error.code, message: result.error.message };
            aborted = true;
            abortController.abort();
            break;
          }
          if (aborted) break; // 已停止：不再推送结果，也不继续取下一份
          done += 1;
          sseSend(res, 'sheet-result', { sheetId: sid, done, total, result });
        }
      })()
    );
  }
  // allSettled：任何 worker 意外 reject 都不吞掉收尾的 done 事件，
  // 否则前端会一直停在「阅卷中」等待一个永远不会来的 done。
  await Promise.allSettled(workers);

  sseSend(res, 'done', { total, done, aborted, fatal, batchIndex, batchCount, lastBatch });
  res.end();
}

/* -------------------------- 安装包发现与下载 ------------------------------ */

function compareVersions(a, b) {
  const pa = String(a || '').split('.').map(Number);
  const pb = String(b || '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function findLatestInstaller() {
  let names;
  try { names = fs.readdirSync(DIST_DIR); }
  catch (_) { return null; }
  let best = null;
  for (const name of names) {
    const m = INSTALLER_RE.exec(name);
    if (!m) continue;
    let stat;
    try { stat = fs.statSync(path.join(DIST_DIR, name)); }
    catch (_) { continue; }
    if (!stat.isFile()) continue;
    if (!best || compareVersions(m[1], best.version) > 0
      || (m[1] === best.version && stat.mtimeMs > best.mtimeMs)) {
      best = {
        version: m[1], fileName: name, size: stat.size,
        mtimeMs: stat.mtimeMs, updatedAt: new Date(stat.mtimeMs).toISOString()
      };
    }
  }
  if (best) delete best.mtimeMs;
  return best;
}

/* ------------------------- 安装包 SHA256（下载校验用） ------------------------- */

const installerShaCache = new Map(); // fileName → { size, mtimeMs, sha256 }
function installerSha256(fileName, stat) {
  const cached = installerShaCache.get(fileName);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return Promise.resolve(cached.sha256);
  }
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(path.join(DIST_DIR, fileName));
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => {
      const sha256 = h.digest('hex');
      installerShaCache.set(fileName, { size: stat.size, mtimeMs: stat.mtimeMs, sha256 });
      resolve(sha256);
    });
  });
}

/* --------------------- 请求来源核验（本机服务门锁） --------------------- */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
function isPrivateIp(h) {
  return /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}
function hostnameOf(hostHeader) {
  try { return new URL('http://' + hostHeader).hostname.toLowerCase(); }
  catch (_) { return ''; }
}
/**
 * 只放行：① Host 为本机回环地址（或局域网模式下的内网 IP，防 DNS 重绑定）；
 * ② 带 Origin 的请求必须来自本机页面或同源页面（挡掉外部网页对本服务的调用）；
 *    Origin: null（file:// / data: / 沙箱页）单独拒绝，否则本机任意 HTML 都能借 Key 烧额度。
 * 地址栏直接访问（无 Origin）不受影响。
 * 仍未覆盖：不带 Origin 的本地进程请求（curl 等）——彻底挡住需要「启动令牌」，属内网共享改造。
 */
function requestAllowed(req) {
  const hostName = hostnameOf(req.headers.host || '');
  if (!LOOPBACK_HOSTS.has(hostName)) {
    const lanMode = RUNTIME.host !== '127.0.0.1' && RUNTIME.host !== 'localhost';
    if (!(lanMode && isPrivateIp(hostName))) return { ok: false, code: 'FORBIDDEN_HOST' };
  }
  const origin = req.headers.origin;
  // Origin: null 是 file:// / data: / 沙箱页面的签名。本机任意一个 HTML（含从网上下载后
  // 双击打开的）都会带它，放行等于让任意本地页面用我们配置的 Key 打 /api/analyze 烧额度。
  // 桌面主窗口是 http://127.0.0.1:端口，地址栏直接访问不带 Origin，两者都不受影响。
  if (origin === 'null') return { ok: false, code: 'FORBIDDEN_ORIGIN' };
  if (origin) {
    let o;
    try { o = new URL(origin); } catch (_) { return { ok: false, code: 'FORBIDDEN_ORIGIN' }; }
    const oh = o.hostname.toLowerCase();
    const sameOrigin = o.host.toLowerCase() === String(req.headers.host || '').toLowerCase();
    if (!LOOPBACK_HOSTS.has(oh) && !sameOrigin) return { ok: false, code: 'FORBIDDEN_ORIGIN' };
  }
  return { ok: true };
}
/** 桌面程序（内置服务端口）与网页服务端口不同，跨端口访问需回显已核验的 Origin。 */
function echoCors(req, res) {
  if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
}

/* --------------------------------- 路由 ---------------------------------- */

const server = http.createServer(async (req, res) => {
  const gate = requestAllowed(req);
  if (!gate.ok) {
    sendJson(res, 403, {
      ok: false,
      error: { code: gate.code, message: '本阅卷服务仅接受来自本机界面的请求' }
    });
    return;
  }
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  try {
    if (pathname.startsWith('/api/')) {
      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          version: VERSION,
          node: process.version,
          host: RUNTIME.host,
          port: RUNTIME.port,
          channels: ['demo', 'custom'],
          time: new Date().toISOString()
        });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/presets') {
        sendJson(res, 200, {
          channel: DEFAULT_CHANNEL,
          grading: DEFAULT_GRADING,
          align: DEFAULT_ALIGN,
          rubricSamples: RUBRIC_SAMPLES
        });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/align-status') {
        sendJson(res, 200, { ok: true, ...getAlignStatus() });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/align/template') {
        sendJson(res, 200, { ok: true, dataUrl: loadTemplate() });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/align/template') {
        const body = await readBody(req);
        const out = saveTemplate(body.image);
        sendJson(res, out.ok ? 200 : 400, { ...out, ...getAlignStatus() });
        return;
      }
      if (req.method === 'DELETE' && pathname === '/api/align/template') {
        const ok = deleteTemplate();
        sendJson(res, 200, { ok, ...getAlignStatus() });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/align') {
        const body = await readBody(req);
        const images = Array.isArray(body.images) ? body.images : [];
        if (!images.length) {
          sendJson(res, 400, { ok: false, error: 'images 不能为空' });
          return;
        }
        if (images.length > 200) {
          sendJson(res, 400, { ok: false, error: '单次对齐不超过 200 张' });
          return;
        }
        try {
          const out = await alignDataUrls(images, body.options || {});
          sendJson(res, 200, out);
        } catch (err) {
          // 对齐异常绝不中断阅卷：整体降级原图
          sendJson(res, 200, {
            ok: false,
            error: err && err.message ? err.message : String(err),
            items: images.map((u) => ({ image: u, status: 'fallback', correlation: 0, reason: '对齐异常，已用原图' }))
          });
        }
        return;
      }
      if (req.method === 'GET' && pathname === '/api/installer/latest') {
        echoCors(req, res);
        const installer = findLatestInstaller();
        if (installer) {
          // 附带 SHA256（按文件大小+修改时间缓存），供前端下载后核验真伪
          try {
            installer.sha256 = await installerSha256(installer.fileName,
              fs.statSync(path.join(DIST_DIR, installer.fileName)));
          } catch (_) { /* 校验信息缺失时前端自动退回直接下载 */ }
        }
        sendJson(res, 200, {
          ok: !!installer,
          currentVersion: VERSION,
          installer,
          downloadUrl: installer
            ? '/api/installer/download?file=' + encodeURIComponent(installer.fileName)
            : null
        });
        return;
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/installer/download') {
        echoCors(req, res);
        const fileName = parsedUrl.searchParams.get('file') || '';
        if (!INSTALLER_RE.test(fileName)) {
          sendJson(res, 400, { error: { code: 'BAD_FILE', message: '非法的安装包文件名' } });
          return;
        }
        const filePath = path.join(DIST_DIR, fileName);
        let stat;
        try { stat = fs.statSync(filePath); }
        catch (_) {
          sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '安装包不存在' } });
          return;
        }
        if (!stat.isFile()) {
          sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '安装包不存在' } });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': stat.size,
          'Content-Disposition': 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(fileName),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store'
        });
        if (req.method === 'HEAD') { res.end(); return; }
        fs.createReadStream(filePath).pipe(res);
        return;
      }
      if (req.method === 'GET' && pathname === '/api/ocr-status') {
        sendJson(res, 200, { ok: true, ...getLocalOcrStatus() });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/test-model') {
        const body = await readBody(req);
        const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
        if (channel.channel !== 'custom') {
          sendJson(res, 200, {
            ok: true,
            channel: 'demo',
            sample: '演示通道无需配置，接口不发起外部请求',
            recognition: { configured: false, skipped: true, ok: true, message: '演示通道不单独测识别接口' },
          });
          return;
        }
        const rc = recognitionChannel(channel);
        const rcOn = rc !== channel;
        const singlePass = channel.passMode === 'single';
        const pingRecog = rcOn && !singlePass && body.withRecognition !== false;
        const [main, recog] = await Promise.all([
          pingModel(channel),
          pingRecog
            ? pingModel(rc)
            : Promise.resolve({
                skipped: true,
                ok: true,
                message: !rcOn ? '识别沿用主模型' : singlePass ? '单次调用模式下识别仍用主模型' : '本次未测',
              }),
        ]);
        sendJson(res, 200, {
          ok: main.ok,
          channel: 'custom',
          sample: main.sample,
          usage: main.usage,
          code: main.code,
          message: main.message,
          details: main.details,
          recognition: { ...recog, configured: rcOn },
        });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/analyze') {
        const body = await readBody(req);
        await runBatch(req, res, body);
        return;
      }
      if (req.method === 'POST' && pathname === '/api/reference') {
        const body = await readBody(req);
        const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
        const questions = Array.isArray(body.questions)
          ? body.questions
          : (Array.isArray(body.grading && body.grading.questions) ? body.grading.questions : []);
        const refScope = normalizeScope({
          subject: body.subject !== undefined ? body.subject : (body.grading && body.grading.subject),
          stage: body.stage !== undefined ? body.stage : (body.grading && body.grading.stage)
        });
        try {
          const out = await generateReferenceRubrics({
            channel,
            questions,
            materials: body.materials || (body.grading && body.grading.materials) || {},
            referenceText: body.referenceText || '',
            only: body.only || null,
            memory: body.memory || null,
            subject: refScope.subject,
            stage: refScope.stage,
            logger: (m) => log('参考答案', m)
          });
          sendJson(res, 200, { ok: true, ...out });
        } catch (err) {
          const code = err instanceof LlmError ? err.code : 'INTERNAL';
          sendJson(res, 200, { ok: false, code, message: err.message, details: err.details || {} });
        }
        return;
      }
      if (req.method === 'POST' && pathname === '/api/omr-locate') {
        const body = await readBody(req);
        const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
        try {
          const out = await locateOmrBoxes({
            channel,
            imageDataUrl: body.imageDataUrl || '',
            questionCount: body.questionCount || 15,
            optionCount: body.optionCount || 4,
            columns: body.columns || 1,
            questionStart: body.questionStart || 1,
            logger: (m) => log('机读定位', m)
          });
          sendJson(res, 200, { ok: true, ...out });
        } catch (err) {
          const code = err instanceof LlmError ? err.code : 'INTERNAL';
          sendJson(res, 200, { ok: false, code, message: err.message, details: err.details || {} });
        }
        return;
      }
      if (req.method === 'POST' && pathname === '/api/omr-handwrite') {
        const body = await readBody(req);
        const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
        try {
          const out = await recognizeHandTable({
            channel,
            imageDataUrl: body.imageDataUrl || '',
            questionCount: body.questionCount || 15,
            questionStart: body.questionStart || 1,
            optionCount: body.optionCount || 4,
            region: body.region || null,
            logger: (m) => log('手写答案表', m)
          });
          sendJson(res, 200, { ok: true, ...out });
        } catch (err) {
          const code = err instanceof LlmError ? err.code : 'INTERNAL';
          sendJson(res, 200, { ok: false, code, message: err.message, details: err.details || {} });
        }
        return;
      }
      if (req.method === 'POST' && pathname === '/api/qid-detect') {
        const body = await readBody(req);
        const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
        try {
          const out = channel.channel === 'custom'
            ? await detectQids({ channel, imageDataUrl: body.imageDataUrl || '', subMode: body.subMode === 'merge' ? 'merge' : 'split', ignoreRedInk: !!body.ignoreRedInk, logger: (m) => log('题号识别', m) })
            : demoDetectQids();
          sendJson(res, 200, { ok: true, ...out });
        } catch (err) {
          const code = err instanceof LlmError ? err.code : 'INTERNAL';
          sendJson(res, 200, { ok: false, code, message: err.message, details: err.details || {} });
        }
        return;
      }
      if (req.method === 'POST' && pathname === '/api/advice') {
        const body = await readBody(req);
        const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
        const student = body.student && typeof body.student === 'object' ? body.student : {};
        const adviceScope = normalizeScope(body);
        const dims = Array.isArray(body.dims) ? body.dims : [];
        const maxChars = Number(body.maxChars) > 0 ? Number(body.maxChars) : undefined;
        const minChars = Number(body.minChars) > 0 ? Number(body.minChars) : undefined;
        try {
          const advice = channel.channel === 'custom'
            ? await generateAdvice({ channel, student, subject: adviceScope.subject, stage: adviceScope.stage, dims, maxChars, minChars, logger: (m) => log('教师建议', m) })
            : demoAdvice(student);
          sendJson(res, 200, { ok: true, advice: String(advice || '') });
        } catch (err) {
          const code = err instanceof LlmError ? err.code : 'INTERNAL';
          sendJson(res, 200, { ok: false, code, message: err.message, details: err.details || {} });
        }
        return;
      }
      if (req.method === 'POST' && pathname === '/api/rubric-review') {
        const body = await readBody(req);
        const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
        const question = body.question && typeof body.question === 'object' ? body.question : {};
        const reviewScope = normalizeScope(body);
        const rubricText = String((question.rubric && question.rubric.text) || '').trim();
        if (channel.channel !== 'custom') {
          sendJson(res, 200, { ok: false, code: 'NO_CHANNEL', message: '演示通道没有真实模型可问，请先在「全局设置」配好接口接入。' });
          return;
        }
        if (!rubricText) {
          sendJson(res, 200, { ok: false, code: 'EMPTY', message: '这道题还没有评分细则可看。' });
          return;
        }
        try {
          const questions = await reviewRubric({
            channel,
            question,
            materials: body.materials,
            subject: reviewScope.subject,
            stage: reviewScope.stage,
            logger: (m) => log('细则审阅', m)
          });
          sendJson(res, 200, { ok: true, questions });
        } catch (err) {
          const code = err instanceof LlmError ? err.code : (err.code || 'INTERNAL');
          sendJson(res, 200, { ok: false, code, message: err.message, details: err.details || {} });
        }
        return;
      }
      if (req.method === 'POST' && pathname === '/api/assistant-chat') {
        const body = await readBody(req);
        const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
        const memory = body.memory && typeof body.memory === 'object' ? body.memory : {};
        const history = Array.isArray(body.history) ? body.history : [];
        const message = body.message || '';
        const questions = Array.isArray(body.questions) ? body.questions : [];
        const chatScope = normalizeScope(body);
        try {
          const raw = channel.channel === 'custom'
            ? await assistantChat({ channel, memory, history, message, questions, subject: chatScope.subject, stage: chatScope.stage, logger: (m) => log('阅卷助手', m) })
            : demoAssistantChat({ message, memory });
          // 题号硬过滤（1.2.1）：真实模型与 demo 通道统一按批改区题目清单对齐。
          const filtered = filterParsedToQuestions(raw, questions);
          sendJson(res, 200, { ok: true, ...filtered.out, droppedQids: filtered.dropped });
        } catch (err) {
          const code = err instanceof LlmError ? err.code : 'INTERNAL';
          sendJson(res, 200, { ok: false, code, message: err.message, details: err.details || {} });
        }
        return;
      }
      if (req.method === 'POST' && pathname === '/api/knowledge/tags') {
        const body = await readBody(req);
        const channel = { ...DEFAULT_CHANNEL, ...(body.channel || {}) };
        const knScope = normalizeScope(body);
        const entries = Array.isArray(body.entries) ? body.entries : [];
        const questions = Array.isArray(body.questions) ? body.questions : [];
        try {
          const out = await generateKnowledgeTags({
            channel, subject: knScope.subject, stage: knScope.stage, entries, questions,
            logger: (m) => log('知识点标签', m)
          });
          const items = [];
          out.byQid.forEach((v, k) => items.push({ qid: k, primary: v.primary, secondary: v.secondary, qidMode: v.qidMode }));
          sendJson(res, 200, { ok: true, items, unmatched: out.unmatched || [], demo: !!out.demo, raw: out.raw || '' });
        } catch (err) {
          const code = err instanceof LlmError ? err.code : 'INTERNAL';
          sendJson(res, 200, { ok: false, code, message: err.message, details: err.details || {} });
        }
        return;
      }
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end('Method Not Allowed');
      return;
    }
    serveStatic(req, res, pathname);
  } catch (err) {
    const code = err && err.code ? err.code : 'INTERNAL';
    log('请求处理异常', code, err && err.message);
    if (!res.headersSent) {
      sendJson(res, code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
        error: { code, message: err && err.message ? err.message : '请求处理失败' }
      });
    } else {
      try { res.end(); } catch (_) { /* noop */ }
    }
  }
});

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

/**
 * 启动服务。既支持命令行直接运行，也支持被 Electron 主进程 require 后调用。
 * @param {Object} [options]
 * @param {Number} [options.port] 监听端口，0 表示由系统动态分配；不传则用默认 5188
 * @param {String} [options.host] 监听地址，默认 127.0.0.1
 * @param {Boolean} [options.verbose] 是否打印日志
 * @param {Boolean} [options.quiet] 是否打印启动横幅
 * @returns {Promise<{server:http.Server, port:Number, host:String, url:String}>}
 */
function start(options = {}) {
  return new Promise((resolve, reject) => {
    if (server.listening) {
      const addr = server.address();
      return resolve(makeHandle(typeof addr === 'object' && addr ? addr.port : RUNTIME.port));
    }
    const port = options.port === undefined ? RUNTIME.port : Number(options.port);
    const host = options.host === undefined ? RUNTIME.host : String(options.host);
    if (options.verbose !== undefined) RUNTIME.verbose = !!options.verbose;

    const onError = (err) => { server.removeListener('listening', onListen); reject(err); };
    const onListen = () => {
      server.removeListener('error', onError);
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      RUNTIME.port = actualPort;
      RUNTIME.host = host;
      if (!options.quiet) printBanner(host, actualPort);
      resolve(makeHandle(actualPort));
    };
    server.once('error', onError);
    server.once('listening', onListen);
    try { server.listen(port, host); }
    catch (err) { server.removeListener('error', onError); server.removeListener('listening', onListen); reject(err); }
  });
}

function makeHandle(port) {
  const host = RUNTIME.host === '0.0.0.0' ? '127.0.0.1' : RUNTIME.host;
  return {
    server,
    port,
    host: RUNTIME.host,
    url: 'http://' + host + ':' + port
  };
}

function printBanner(host, port) {
  const shown = host === '0.0.0.0' ? 'localhost' : host;
  console.log('');
  console.log('  文砚判 v' + VERSION);
  console.log('  工作台地址: http://' + shown + ':' + port);
  console.log('  监听范围  : ' + host + '（默认仅本机可访问，外部设备无法访问）');
  console.log('  演示通道  : 首次打开可直接点「开始阅卷」跑通全流程');
  console.log('');
}

/** 关闭服务。 */
function stop() {
  return new Promise((resolve) => {
    // 同步回收本地 OCR 子进程，避免孤儿进程驻留内存
    try { shutdownOcr(); } catch (_) { /* noop */ }
    if (!server.listening) return resolve();
    server.close(() => resolve());
  });
}

/** 是否作为命令行主模块运行。 */
function isMain() {
  if (!require.main || !require.main.filename) return false;
  try { return require.main.filename === __filename; }
  catch (_) { return false; }
}

if (isMain()) {
  start().catch((err) => {
    console.error('服务启动失败：', err && err.message ? err.message : err);
    process.exitCode = 1;
  });
  process.on('SIGINT', () => {
    console.log('\n正在关闭服务…');
    stop().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500);
  });
}

module.exports = { start, stop, createServer: () => server, VERSION, RUNTIME };
