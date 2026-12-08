'use strict';

/**
 * 停止阅卷取消信号的真实 HTTP 集成验证。
 *
 * 重点验证：Node 22 下 req.close 在「请求体读完」时就已触发，客户端断开 SSE
 * 只有 res.close 会触发。修复必须监听 res.close，才能真正把 abort 透传到模型请求。
 * 这里在加载 server.js 前替换 pipeline.analyzeSheet 捕获 signal，
 * 用真实 fetch 请求 + 中途断开，观测服务端传入的 signal 是否被 abort。
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const Module = require('module');

let capturedSignal = null;
let releaseAnalyze = null;
const analyzeStarted = new Promise((resolve) => { releaseAnalyze = resolve; });

// 在 server.js 加载前替换 pipeline 导出，捕获 analyzeSheet 收到的 signal。
const pipelinePath = require.resolve('../src/pipeline');
const realPipeline = require(pipelinePath);
const stubAnalyze = async (params) => {
  capturedSignal = params.signal;
  releaseAnalyze();
  // 停留在「模型请求在途」状态，直到 signal 被 abort（模拟真实模型调用被中止）。
  await new Promise((resolve) => {
    if (!params.signal) return resolve();
    if (params.signal.aborted) return resolve();
    params.signal.addEventListener('abort', resolve, { once: true });
  });
  if (capturedSignal && capturedSignal.aborted) {
    const e = new Error('ABORTED'); e.name = 'ABORTED'; throw e;
  }
  return { status: 'ok', items: [] };
};
realPipeline.analyzeSheet = stubAnalyze;

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '../src/pipeline' || request === './src/pipeline' || request === pipelinePath) {
    return realPipeline;
  }
  return originalLoad.apply(this, arguments);
};

const serverModule = require('../server');
Module._load = originalLoad;

function postAnalyze(port, onFirstFrame) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      channel: { channel: 'custom', endpoint: 'http://127.0.0.1:1/v1/chat/completions', apiKey: 'x', model: 'm' },
      grading: { questions: [{ id: '1', text: 'q', score: 1, type: 'essay' }] },
      sheets: [{ id: 's1', name: 's1', pages: [], columnMode: 'page', segments: [], regions: [] }]
    });
    const req = http.request({
      host: '127.0.0.1', port, path: '/api/analyze', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      let buf = '';
      res.on('data', (c) => {
        buf += c.toString();
        if (buf.indexOf('\n\n') >= 0 && onFirstFrame) onFirstFrame(req);
      });
      res.on('end', () => resolve());
      res.on('error', reject);
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); else resolve(); });
    req.end(body);
  });
}

test('客户端断开 SSE 后，服务端把 abort 透传到 analyzeSheet 的 signal', async () => {
  const port = 0;
  const info = await serverModule.start({ port, host: '127.0.0.1' });
  const actualPort = info.port || port;

  let reqToAbort = null;
  const firstFrame = new Promise((resolve) => {
    const handler = (req) => { reqToAbort = req; resolve(); };
    postAnalyze(actualPort, handler).catch(() => {});
  });

  await Promise.race([
    firstFrame,
    new Promise((_, rej) => setTimeout(() => rej(new Error('未收到 SSE 首帧')), 4000))
  ]);
  await Promise.race([
    analyzeStarted,
    new Promise((_, rej) => setTimeout(() => rej(new Error('analyzeSheet 未被调用')), 4000))
  ]);

  assert.ok(capturedSignal, '应捕获到传入流水线的 signal');
  assert.strictEqual(capturedSignal.aborted, false, '断开前 signal 不应已中止');

  // 模拟用户点击「停止阅卷」：前端 abort 掉 fetch，等价于断开 TCP 连接。
  reqToAbort.destroy();

  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.strictEqual(capturedSignal.aborted, true, '客户端断开后，流水线 signal 必须被 abort（否则模型继续计费）');

  await serverModule.stop();
});
