'use strict';

/**
 * 本地 OCR 引擎管理器（PaddleOCR 系 · RapidOCR-json / PP-OCRv4 sidecar）。
 *
 * 为什么用 RapidOCR-json 而不是 PaddleOCR-json：
 *   - 两者是同作者、同一套 stdio 协议（写一行 {"image_base64":...}\n，读一行 {"code","data"}）；
 *   - RapidOCR-json 基于 onnxruntime，**不依赖 AVX 指令集**，老旧教师机也能跑；
 *     PaddleOCR-json 依赖 Intel MKL，无 AVX 会直接非法指令崩溃；
 *   - 精简后（仅简体中文 V4 模型）约 32MB，是 PaddleOCR-json 精简后（~240MB）的 1/7；
 *   - 跑的是更新的 PP-OCRv4 模型，中文识别质量与 PaddleOCR-json 持平或更好。
 *
 * 设计要点：
 *   - 懒启动：第一次识别才拉起子进程；空闲一段时间自动退出，释放内存；
 *   - 串行队列：子进程严格一问一答，用互斥链保证请求不交错；
 *   - 崩溃自愈：子进程异常退出/写入失败时，自动重启并重试一次；
 *   - 超时保护：单张识别超时则判定卡死，杀进程重启；
 *   - 进程退出清理：server 关闭时 kill 子进程，不留孤儿。
 *
 * 仅在桌面版（Windows）可用；浏览器模式 / 非 win32 平台 available=false，
 * 上层据此回退到云端视觉模型识别。
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const EXE_NAME = 'RapidOCR-json.exe';
// 简体中文 PP-OCRv4 模型（精简发行包只保留这一组）
const MODEL_ARGS = [
  '--models=models',
  '--det=ch_PP-OCRv4_det_infer.onnx',
  '--cls=ch_ppocr_mobile_v2.0_cls_infer.onnx',
  '--rec=rec_ch_PP-OCRv4_infer.onnx',
  '--keys=ppocr_keys_v1.txt',
  '--doAngle=1',       // 启用方向分类
  '--mostAngle=1'      // 取最可能方向
];
const DEFAULT_MAX_SIDE_LEN = 1600;   // 长边上限：越大越清晰但越慢，答题区裁剪图 1600 足够
const DEFAULT_TIMEOUT_MS = 30000;    // 单张识别超时
const DEFAULT_IDLE_MS = 5 * 60 * 1000; // 空闲 5 分钟自动退出子进程
const INIT_TIMEOUT_MS = 20000;       // 引擎初始化握手超时

/** 单例运行态。 */
const RUNTIME = {
  proc: null,
  initialized: false,
  starting: null,      // 正在启动的 Promise，避免并发重复拉起
  buffer: '',          // stdout 行缓冲
  pendingLines: [],    // 已切好但暂无等待者的整行（解决数据早于 nextLine 注册的竞态）
  lineWaiters: [],     // 等待下一行的 resolver 队列
  mutex: Promise.resolve(), // 串行互斥链
  idleTimer: null,
  version: '',
  exitHandlerBound: false
};

/**
 * 解析引擎目录：
 *   1) 环境变量 WENYAN_OCR_DIR（测试/自定义覆盖，最高优先）；
 *   2) 打包后：process.resourcesPath/ocr（electron-builder extraResources 投放）；
 *   3) 开发期：项目根 vendor/ocr（src/.. 即项目根）。
 * 返回目录与 exe 绝对路径，以及是否可用。
 */
function resolveOcrEngine() {
  const candidates = [];
  if (process.env.WENYAN_OCR_DIR) candidates.push(String(process.env.WENYAN_OCR_DIR));
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'ocr'));
  candidates.push(path.join(__dirname, '..', 'vendor', 'ocr'));

  for (const dir of candidates) {
    const exe = path.join(dir, EXE_NAME);
    try {
      if (fs.existsSync(exe)) return { dir, exe, found: true };
    } catch (_) { /* noop */ }
  }
  return { dir: candidates[candidates.length - 1], exe: '', found: false };
}

/** 本地 OCR 是否可用（平台 + 引擎文件存在）。 */
function localOcrAvailable() {
  if (process.platform !== 'win32') {
    return { available: false, reason: '当前平台（' + process.platform + '）暂不支持内置本地 OCR，仅 Windows 桌面版可用' };
  }
  const eng = resolveOcrEngine();
  if (!eng.found) {
    return { available: false, reason: '未找到本地 OCR 引擎文件（' + EXE_NAME + '）' };
  }
  return { available: true, reason: '', dir: eng.dir };
}

/** 对外：本地 OCR 状态（供 /api/ocr-status 与前端开关展示）。 */
function getLocalOcrStatus() {
  const avail = localOcrAvailable();
  return {
    available: !!avail.available,
    engine: 'RapidOCR-json (PP-OCRv4)',
    running: !!(RUNTIME.proc && RUNTIME.initialized),
    version: RUNTIME.version || '',
    reason: avail.reason || ''
  };
}

/** 绑定进程退出清理（只绑一次）。 */
function bindExitHandler() {
  if (RUNTIME.exitHandlerBound) return;
  RUNTIME.exitHandlerBound = true;
  const kill = () => { try { shutdownOcr(); } catch (_) { /* noop */ } };
  process.on('exit', kill);
  process.on('SIGINT', () => { kill(); process.exit(0); });
  process.on('SIGTERM', () => { kill(); process.exit(0); });
}

/** 追加 stdout 数据，按行分发给等待者；无等待者则缓存为待处理行。 */
function onStdoutData(chunk) {
  RUNTIME.buffer += chunk.toString('utf8');
  let idx;
  // eslint-disable-next-line no-cond-assign
  while ((idx = RUNTIME.buffer.indexOf('\n')) >= 0) {
    const line = RUNTIME.buffer.slice(0, idx).replace(/\r$/, '');
    RUNTIME.buffer = RUNTIME.buffer.slice(idx + 1);
    if (!line.trim()) continue;
    const waiter = RUNTIME.lineWaiters.shift();
    if (waiter) waiter.resolve(line);
    else RUNTIME.pendingLines.push(line); // 数据早于等待者到达：先存，nextLine 优先取
  }
}

/** 等待引擎输出的下一行（带超时）；优先消费已缓存的行。 */
function nextLine(timeoutMs, what) {
  if (RUNTIME.pendingLines.length) {
    return Promise.resolve(RUNTIME.pendingLines.shift());
  }
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject };
    RUNTIME.lineWaiters.push(waiter);
    const timer = setTimeout(() => {
      const i = RUNTIME.lineWaiters.indexOf(waiter);
      if (i >= 0) RUNTIME.lineWaiters.splice(i, 1);
      reject(new Error('等待引擎' + (what || '输出') + '超时'));
    }, timeoutMs);
    waiter.resolve = (v) => { clearTimeout(timer); resolve(v); };
    waiter.reject = (e) => { clearTimeout(timer); reject(e); };
  });
}

/** 拉起子进程并完成初始化握手。 */
function startEngine() {
  if (RUNTIME.proc && RUNTIME.initialized) return Promise.resolve();
  if (RUNTIME.starting) return RUNTIME.starting;

  const avail = localOcrAvailable();
  if (!avail.available) return Promise.reject(new Error(avail.reason || '本地 OCR 不可用'));
  const eng = resolveOcrEngine();

  RUNTIME.starting = new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => { if (!settled) { settled = true; cleanupAfterFailure(); reject(err); } };
    const ok = () => { if (!settled) { settled = true; resolve(); } };

    let proc;
    try {
      proc = spawn(eng.exe, MODEL_ARGS.concat(['--maxSideLen=' + DEFAULT_MAX_SIDE_LEN]), {
        cwd: eng.dir,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (e) {
      return fail(new Error('启动本地 OCR 引擎失败：' + (e && e.message ? e.message : String(e))));
    }

    RUNTIME.proc = proc;
    RUNTIME.buffer = '';
    RUNTIME.pendingLines = [];
    RUNTIME.lineWaiters = [];
    RUNTIME.initialized = false;

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', onStdoutData);
    proc.stderr.on('data', () => { /* 引擎的推理日志走 stderr，忽略 */ });
    proc.on('error', (e) => {
      // 无法启动（如缺 AVX、文件损坏）
      fail(new Error('本地 OCR 引擎进程错误：' + (e && e.message ? e.message : String(e))));
      markDead();
    });
    proc.on('exit', (code, signal) => {
      // 运行中退出：唤醒所有等待者失败，标记为未初始化，下次请求自动重启
      markDead();
      const msg = '本地 OCR 引擎已退出（code=' + code + ' signal=' + signal + '）';
      RUNTIME.lineWaiters.splice(0).forEach((w) => w.reject(new Error(msg)));
    });

    // 握手：读若干行直到出现 "OCR init completed"
    (async () => {
      const deadline = Date.now() + INIT_TIMEOUT_MS;
      while (Date.now() < deadline) {
        let line;
        try {
          line = await nextLine(Math.max(500, deadline - Date.now()), '初始化');
        } catch (e) {
          return fail(new Error('本地 OCR 引擎初始化超时（' + INIT_TIMEOUT_MS + 'ms）'));
        }
        const m = /RapidOCR-json v([\d.]+)/i.exec(line) || /PaddleOCR-json v([\d.]+)/i.exec(line);
        if (m) RUNTIME.version = m[1];
        if (line.indexOf('OCR init completed') >= 0) {
          RUNTIME.initialized = true;
          bindExitHandler();
          return ok();
        }
        if (/not found|does not exist|failed/i.test(line)) {
          return fail(new Error('本地 OCR 引擎初始化失败：' + line));
        }
      }
      return fail(new Error('本地 OCR 引擎初始化超时'));
    })();
  });

  const p = RUNTIME.starting;
  // 无论成败都清空 starting，允许后续重新启动
  p.then(() => { RUNTIME.starting = null; }, () => { RUNTIME.starting = null; });
  return p;
}

function cleanupAfterFailure() {
  markDead();
}

/** 标记进程已死并尽量回收。 */
function markDead() {
  RUNTIME.initialized = false;
  RUNTIME.pendingLines = [];
  const proc = RUNTIME.proc;
  RUNTIME.proc = null;
  if (proc) {
    try { proc.stdout.removeAllListeners('data'); } catch (_) { /* noop */ }
    try { if (proc.exitCode === null && !proc.killed) proc.kill('SIGKILL'); } catch (_) { /* noop */ }
  }
}

/** 复位空闲计时器：空闲过久自动退出子进程，释放内存。 */
function touchIdle(idleMs) {
  clearTimeout(RUNTIME.idleTimer);
  const ms = Number(idleMs) > 0 ? Number(idleMs) : DEFAULT_IDLE_MS;
  RUNTIME.idleTimer = setTimeout(() => { try { shutdownOcr(); } catch (_) { /* noop */ } }, ms);
  if (RUNTIME.idleTimer && typeof RUNTIME.idleTimer.unref === 'function') RUNTIME.idleTimer.unref();
}

/** 关闭引擎（同步尽力而为）。 */
function shutdownOcr() {
  clearTimeout(RUNTIME.idleTimer);
  RUNTIME.idleTimer = null;
  RUNTIME.starting = null;
  RUNTIME.lineWaiters.splice(0).forEach((w) => { try { w.reject(new Error('本地 OCR 引擎已关闭')); } catch (_) { /* noop */ } });
  markDead();
}

/** 在互斥链上串行执行一次「写请求行 → 读响应行」。 */
function runSerial(fn) {
  const run = RUNTIME.mutex.then(fn, fn); // 前一个无论成败都继续
  // 保持链不中断
  RUNTIME.mutex = run.then(() => {}, () => {});
  return run;
}

/**
 * 识别一张 base64 图片（无 data: 前缀）。
 * @returns {Promise<{code:number, items:Array<{text:string,box:Array,score:number}>, message:string}>}
 *   code=100 有文字；101 空白无文字；其它为错误。
 */
async function ocrBase64Once(imageBase64, opts) {
  const timeoutMs = Number(opts && opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
  await startEngine();
  const proc = RUNTIME.proc;
  if (!proc || !RUNTIME.initialized) throw new Error('本地 OCR 引擎未就绪');

  return await new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn2, arg) => { if (!done) { done = true; fn2(arg); } };

    const respPromise = nextLine(timeoutMs, '识别结果').then((line) => {
      let parsed;
      try { parsed = JSON.parse(line); }
      catch (e) { return finish(reject, new Error('本地 OCR 返回内容无法解析为 JSON：' + line.slice(0, 120))); }
      finish(resolve, parsed);
    }, (err) => {
      // 超时或进程退出：判定卡死，杀进程以便下次重启
      markDead();
      finish(reject, err);
    });

    const payload = JSON.stringify({ image_base64: imageBase64 }, null, 0) + '\n';
    try {
      proc.stdin.write(payload, 'utf8', (err) => {
        if (err) { markDead(); finish(reject, new Error('向本地 OCR 引擎写入失败：' + err.message)); }
      });
    } catch (e) {
      markDead();
      finish(reject, new Error('向本地 OCR 引擎写入异常：' + (e && e.message ? e.message : String(e))));
    }
    // respPromise 已在 then/catch 中处理，无需 await
    void respPromise;
  });
}

/**
 * 识别一张 base64 图片，崩溃自动重启重试一次。
 */
async function ocrBase64(imageBase64, opts) {
  const idleMs = opts && opts.idleMs;
  try {
    const out = await runSerial(() => ocrBase64Once(imageBase64, opts));
    touchIdle(idleMs);
    return normalizeOcrResult(out);
  } catch (e) {
    // 崩溃/超时：重启后重试一次
    shutdownOcr();
    try {
      const out = await runSerial(() => ocrBase64Once(imageBase64, opts));
      touchIdle(idleMs);
      return normalizeOcrResult(out);
    } catch (e2) {
      throw e2;
    }
  }
}

/** 把引擎原始返回归一化为 {code, items, message}。 */
function normalizeOcrResult(raw) {
  const code = raw && raw.code !== undefined && raw.code !== null ? Number(raw.code) : NaN;
  const data = raw ? raw.data : null;
  if (code === 100 && Array.isArray(data)) {
    const items = data
      .filter((x) => x && typeof x === 'object')
      .map((x) => ({
        text: String(x.text || ''),
        box: Array.isArray(x.box) ? x.box : [],
        score: Number.isFinite(Number(x.score)) ? Number(x.score) : 0
      }));
    return { code: 100, items, message: '' };
  }
  if (code === 101) return { code: 101, items: [], message: '' }; // 空白图，正常
  const msg = typeof data === 'string' ? data : (data ? JSON.stringify(data).slice(0, 200) : '');
  return { code: Number.isFinite(code) ? code : -1, items: [], message: msg };
}

/** 从 dataUrl 提取纯 base64（去掉 data:...;base64, 前缀）。 */
function dataUrlToBase64(dataUrl) {
  const s = String(dataUrl || '');
  const comma = s.indexOf(',');
  if (s.slice(0, 5).toLowerCase() === 'data:' && comma > 0) return s.slice(comma + 1);
  return s; // 已是纯 base64
}

/**
 * 识别一张 dataUrl 图片，返回归一化结果。
 * @returns {Promise<{ok:boolean, code:number, items:Array, message:string}>}
 */
async function ocrDataUrl(dataUrl, opts) {
  const avail = localOcrAvailable();
  if (!avail.available) return { ok: false, code: -1, items: [], message: avail.reason || '本地 OCR 不可用' };
  const b64 = dataUrlToBase64(dataUrl);
  if (!b64) return { ok: false, code: -1, items: [], message: '空图片' };
  try {
    const out = await ocrBase64(b64, opts);
    const ok = out.code === 100 || out.code === 101; // 101 空白也算成功识别（作答为空）
    return { ok, code: out.code, items: out.items, message: out.message };
  } catch (e) {
    return { ok: false, code: -1, items: [], message: e && e.message ? e.message : String(e) };
  }
}

module.exports = {
  EXE_NAME,
  resolveOcrEngine,
  localOcrAvailable,
  getLocalOcrStatus,
  ocrDataUrl,
  ocrBase64,
  dataUrlToBase64,
  normalizeOcrResult,
  shutdownOcr,
  // 供测试注入
  _RUNTIME: RUNTIME
};
