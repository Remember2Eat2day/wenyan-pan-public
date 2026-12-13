'use strict';

/**
 * 本机服务边界回归（D1 + D3）：node test/local-guard.test.js
 *
 * D1：静态资源的前缀校验必须闭合到路径分隔符，否则与 public 同级的 public-x 目录也算通过。
 * D3：Origin: null 是 file:// / data: / 沙箱页面的签名。以前直接跳过校验，等于允许本机任意
 *     一个 HTML（包括从网上下载后双击打开的）用我们配置的 Key 打 /api/analyze 烧额度。
 *
 * 进程内起服务（server.js 只在作为主模块时才自行 listen），端口交给系统分配，测完关掉。
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { start, stop } = require('../server');

function req(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: headers || {} }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

/** 带真实请求体：content-length 与实际不符时 Node 自己会先回 400，根本测不到门禁。 */
function postAnalyze(port, origin) {
  return req(port, 'POST', '/api/analyze', { origin, 'content-type': 'application/json' }, '{}');
}

async function withServer(fn) {
  const handle = await start({ port: 0, host: '127.0.0.1' });
  try { return await fn(handle.port); } finally {
    try { await stop(); } catch (e) { /* 已关闭 */ }
  }
}

test('D1 静态前缀闭合到分隔符，且不回显 public 之外的文件', () => withServer(async (port) => {
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(/filePath\.startsWith\(PUBLIC_DIR \+ path\.sep\)/.test(src), '前缀校验必须闭合到 path.sep');
  assert.ok(!/if \(!filePath\.startsWith\(PUBLIC_DIR\)\)/.test(src), '不能留未闭合的旧写法');
  const traversal = await req(port, 'GET', '/..%2fserver.js', {});
  assert.ok(traversal.status === 403 || traversal.status === 404, '目录穿越不得回显源码：' + traversal.status);
  assert.ok(traversal.body.indexOf('createServer') < 0, '响应体里不能出现服务端源码片段');
  const okStatic = await req(port, 'GET', '/favicon-16.png', {});
  assert.strictEqual(okStatic.status, 200, 'public 内的静态资源仍要正常给：' + okStatic.status);
}));

test('D3 本机页面可用的三种来源照旧放行', () => withServer(async (port) => {
  const same = await req(port, 'GET', '/api/health', { origin: 'http://127.0.0.1:' + port });
  assert.strictEqual(same.status, 200, '同源（桌面主窗口口径）必须放行：' + same.status);
  const localhost = await req(port, 'GET', '/api/health', { origin: 'http://localhost:' + port });
  assert.strictEqual(localhost.status, 200, 'localhost 口径同样放行：' + localhost.status);
  const bare = await req(port, 'GET', '/api/health', {});
  assert.strictEqual(bare.status, 200, '地址栏直接访问（无 Origin）不受影响：' + bare.status);
}));

test('D3 Origin 为 null / file:// / data: / 外站一律 403', () => withServer(async (port) => {
  const nullOrigin = await postAnalyze(port, 'null');
  assert.strictEqual(nullOrigin.status, 403, 'Origin: null 必须被拒：' + nullOrigin.status);
  assert.ok(/FORBIDDEN_ORIGIN/.test(nullOrigin.body), '要给出可诊断的错误码：' + nullOrigin.body);
  const evilFile = await postAnalyze(port, 'file://');
  assert.strictEqual(evilFile.status, 403, 'file:// 来源同样拒绝：' + evilFile.status);
  const dataPage = await postAnalyze(port, 'data:text/html,x');
  assert.strictEqual(dataPage.status, 403, 'data: 页面同样拒绝：' + dataPage.status);
  const external = await postAnalyze(port, 'https://evil.example.com');
  assert.strictEqual(external.status, 403, '外站 Origin 仍被拒：' + external.status);
}));

test('伪造 Host 头（DNS 重绑定）仍被挡在门外', () => withServer(async (port) => {
  const badHost = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/health', headers: { host: 'evil.example.com' } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    r.on('error', reject); r.end();
  });
  assert.strictEqual(badHost.status, 403, '非本机 Host 应被拒：' + badHost.status);
  assert.ok(/FORBIDDEN_HOST/.test(badHost.body), '应报 FORBIDDEN_HOST：' + badHost.body);
}));
