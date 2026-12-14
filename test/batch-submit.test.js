'use strict';

/**
 * 分批提交 + 413 友好提示的真实 HTTP 集成验证。
 * 1) batch 元信息被服务端接收，SSE start/done 带全局总数与批次标记；
 * 2) 请求体超限时返回真正的 413 JSON（而不是掐断连接让前端看到连接中断）。
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const serverModule = require('../server');

function post(port, path, bodyObj, onFrame) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj);
    const req = http.request({
      host: '127.0.0.1', port, path, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      let text = '';
      res.on('data', (c) => {
        text += c.toString();
        if (onFrame && text.indexOf('\n\n') >= 0) onFrame(text);
      });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function collectSse(text) {
  const events = {};
  text.split('\n\n').forEach((frame) => {
    const ev = (frame.match(/event:\s*(.+)/) || [])[1];
    const dt = (frame.match(/data:\s*(.+)/) || [])[1];
    if (ev && dt) { try { events[ev] = JSON.parse(dt); } catch (_) {} }
  });
  return events;
}

test('分批提交：服务端回传批次标记与全局总数', async () => {
  const info = await serverModule.start({ port: 0, host: '127.0.0.1' });
  const port = info.port;
  const questions = [{ id: '1', text: '测试题', points: 10, type: 'ai' }];
  const sheets = [
    { id: 'a', name: 'A', columnMode:'region', regions:[{page:1,part:1,qid:'1',dataUrl:'data:image/png;base64,AA=='}] },
    { id: 'b', name: 'B', columnMode:'region', regions:[{page:1,part:1,qid:'1',dataUrl:'data:image/png;base64,AA=='}] }
  ];
  const { text } = await post(port, '/api/analyze', {
    channel: { channel: 'demo' },
    grading: { questions },
    sheets,
    batch: { index: 0, count: 3, total: 6, doneOffset: 2 }
  });
  const ev = collectSse(text);
  assert.ok(ev.start, '应收到 start 事件');
  assert.strictEqual(ev.start.total, 6, 'start.total 应为全局份数');
  assert.strictEqual(ev.start.batchIndex, 0, '应回传批次序号');
  assert.strictEqual(ev.start.batchCount, 3, '应回传批次数');
  assert.strictEqual(ev.start.lastBatch, false, '非末批 lastBatch 应为 false');
  assert.equal(ev['sheet-result'].result.status,'done');
  assert.ok(ev.done, '应收到 done 事件');
  assert.strictEqual(ev.done.done, 4, '本批 2 份 + 偏移 2 = 全局完成 4 份');
  assert.strictEqual(ev.done.lastBatch, false, '非末批不应标记完成');
  await serverModule.stop();
});

test('末批标记 lastBatch=true', async () => {
  const info = await serverModule.start({ port: 0, host: '127.0.0.1' });
  const { text } = await post(info.port, '/api/analyze', {
    channel: { channel: 'demo' },
    grading: { questions: [{ id: '1', text: 'q', points: 1, type: 'ai' }] },
    sheets: [{ id: 'z', name: 'Z', columnMode:'region', regions:[{page:1,part:1,qid:'1',dataUrl:'data:image/png;base64,AA=='}] }],
    batch: { index: 2, count: 3, total: 3, doneOffset: 2 }
  });
  const ev = collectSse(text);
  assert.strictEqual(ev.start.lastBatch, true);
  assert.strictEqual(ev.done.lastBatch, true);
  assert.strictEqual(ev.done.done, 3);
  await serverModule.stop();
});

test('请求体超限返回可读的 413 JSON（不掐断连接）', async () => {
  const info = await serverModule.start({ port: 0, host: '127.0.0.1' });
  // 构造略超 80MB 的请求体（用一个大字符串字段，避免真的造 80MB 图片）
  const huge = 'x'.repeat(80 * 1024 * 1024 + 1024);
  const res = await post(info.port, '/api/reference', { referenceText: huge });
  assert.strictEqual(res.status, 413, '应返回 413 状态码');
  assert.ok(res.text.indexOf('PAYLOAD_TOO_LARGE') >= 0, '响应体应含错误码');
  assert.ok(res.text.indexOf('超过') >= 0, '应有可读的中文提示');
  await serverModule.stop();
});
