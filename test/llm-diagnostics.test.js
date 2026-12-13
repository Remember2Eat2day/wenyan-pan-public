'use strict';

/**
 * 大模型客户端故障诊断测试：node test/llm-diagnostics.test.js
 *
 * 用本地 mock HTTP 服务模拟接口返回，覆盖：
 *   1) 推理模型把结果放在 reasoning_content → 自动回退
 *   2) content 为空 + finish_reason=length → 提示调大 max_tokens
 *   3) content 为空 + content_filter → 提示被安全拦截
 *   4) refusal 字段 → 提示模型拒绝
 *   5) 诊断细节（finishReason/messageKeys/body）随错误透传
 */

const assert = require('assert');
const http = require('http');
const { callChat, classifyHttp, LlmError } = require('../src/llm');

let passed = 0;
let failed = 0;

function t(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log('  ✓ ' + name); })
    .catch((err) => { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); });
}

/** listen(0) 在 Windows 保留端口段会随机报 EACCES：失败必须重试，否则套件静默挂死。 */
function listenWithRetry(srv, cb) {
  let left = 8;
  const ok = () => { srv.removeAllListeners('error'); cb(); };
  const bad = () => {
    srv.removeAllListeners('listening');
    if (--left <= 0) throw new Error('listen(0) 连续 8 次失败：本机可用端口段被系统保留');
    setTimeout(() => { srv.once('error', bad); srv.once('listening', ok); srv.listen(0, '127.0.0.1'); }, 80);
  };
  srv.once('error', bad);
  srv.once('listening', ok);
  srv.listen(0, '127.0.0.1');
}

/** 起一个只返回固定 JSON 的临时服务。 */
function mockServer(payload, status) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(status || 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
    listenWithRetry(srv, () => {
      resolve({
        config: {
          channel: 'custom',
          endpoint: 'http://127.0.0.1:' + srv.address().port + '/chat/completions',
          model: 'mock-model',
          authType: 'none',
          maxRetries: 0,
          timeoutMs: 5000
        },
        close: () => new Promise((r) => srv.close(r))
      });
    });
  });
}

function completion(content, extra) {
  return {
    choices: [{
      finish_reason: 'stop',
      message: Object.assign({ role: 'assistant', content: content }, extra || {})
    }],
    usage: { total_tokens: 42 }
  };
}

(async () => {
  console.log('\n[推理模型兼容]');

  await t('content 为空但 reasoning_content 有内容时自动回退', async () => {
    const srv = await mockServer(completion(null, {
      reasoning_content: '{"results":[{"region":1,"answer":"光合作用"}]}'
    }));
    try {
      const res = await callChat(srv.config, [{ role: 'user', content: 'hi' }], { label: 'test' });
      assert.strictEqual(res.content.indexOf('光合作用') > 0, true);
      assert.strictEqual(res.usage.total_tokens, 42);
    } finally { await srv.close(); }
  });

  await t('content 是空字符串时也会回退到 reasoning_content', async () => {
    const srv = await mockServer(completion('', { reasoning: '思考结果文本' }));
    try {
      const res = await callChat(srv.config, [{ role: 'user', content: 'hi' }], {});
      assert.strictEqual(res.content, '思考结果文本');
    } finally { await srv.close(); }
  });

  await t('content 是思考文字、reasoning_content 有 JSON 时自动择优使用 JSON', async () => {
    const thinking = '我们需要识别图片中答题卡内容。需要输出JSON。我们来看图像。左栏顶部有姓名和考号，需要仔细辨认手写。';
    const srv = await mockServer(completion(thinking, {
      reasoning_content: '{"items":[{"qid":"16（1）","answer":"光合作用"}]}'
    }));
    try {
      const res = await callChat(srv.config, [{ role: 'user', content: 'hi' }], { label: 'test' });
      assert.ok(res.content.indexOf('"items"') >= 0, res.content);
      assert.strictEqual(res.content.indexOf('我们需要'), -1);
    } finally { await srv.close(); }
  });

  await t('content 与 reasoning_content 都有 JSON 时优先使用 content', async () => {
    const srv = await mockServer(completion('{"sheet":{"student_id":"001"}}', {
      reasoning_content: '{"thinking":true}'
    }));
    try {
      const res = await callChat(srv.config, [{ role: 'user', content: 'hi' }], {});
      assert.ok(/student_id/.test(res.content), res.content);
      assert.strictEqual(res.content.indexOf('thinking'), -1);
    } finally { await srv.close(); }
  });

  console.log('\n[空内容诊断]');

  await t('finish_reason=length 时提示调大最大 Token', async () => {
    const payload = {
      choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '' } }]
    };
    const srv = await mockServer(payload);
    try {
      let err;
      try { await callChat(srv.config, [{ role: 'user', content: 'hi' }], {}); }
      catch (e) { err = e; }
      assert.ok(err instanceof LlmError);
      assert.strictEqual(err.code, 'BAD_RESPONSE');
      assert.ok(/最大 Token/.test(err.message), '错误消息应提示调大 Token：' + err.message);
      assert.strictEqual(err.details.finishReason, 'length');
    } finally { await srv.close(); }
  });

  await t('finish_reason=content_filter 时提示被安全拦截', async () => {
    const payload = {
      choices: [{ finish_reason: 'content_filter', message: { role: 'assistant', content: '' } }]
    };
    const srv = await mockServer(payload);
    try {
      let err;
      try { await callChat(srv.config, [{ role: 'user', content: 'hi' }], {}); }
      catch (e) { err = e; }
      assert.ok(/安全策略/.test(err.message), err.message);
      assert.strictEqual(err.details.finishReason, 'content_filter');
    } finally { await srv.close(); }
  });

  await t('refusal 字段被带入错误消息与 details', async () => {
    const payload = {
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '', refusal: '抱歉，无法处理该请求' } }]
    };
    const srv = await mockServer(payload);
    try {
      let err;
      try { await callChat(srv.config, [{ role: 'user', content: 'hi' }], {}); }
      catch (e) { err = e; }
      assert.ok(/拒绝回答/.test(err.message), err.message);
      assert.ok(/无法处理/.test(err.details.refusal));
    } finally { await srv.close(); }
  });

  await t('错误 details 带 messageKeys / choiceCount / body 便于定位', async () => {
    const payload = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '' } }], usage: {} };
    const srv = await mockServer(payload);
    try {
      let err;
      try { await callChat(srv.config, [{ role: 'user', content: 'hi' }], {}); }
      catch (e) { err = e; }
      assert.ok(/role/.test(err.details.messageKeys), err.details.messageKeys);
      assert.strictEqual(err.details.choiceCount, 1);
      assert.ok(/finish_reason/.test(err.details.body), err.details.body);
    } finally { await srv.close(); }
  });

  await t('正常 content 仍然原样返回，不受兼容逻辑影响', async () => {
    const srv = await mockServer(completion('{"ok":true}'));
    try {
      const res = await callChat(srv.config, [{ role: 'user', content: 'hi' }], {});
      assert.strictEqual(res.content, '{"ok":true}');
    } finally { await srv.close(); }
  });

  await t('extraBody 参数会合并进请求体（如关闭 DeepSeek 思考）', async () => {
    let seen = null;
    const srv = await new Promise((resolve) => {
      const s = http.createServer((req, res) => {
        let b = '';
        req.on('data', (d) => { b += d; });
        req.on('end', () => {
          seen = JSON.parse(b);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(completion('{"ok":true}')));
        });
      });
      listenWithRetry(s, () => resolve({
        config: {
          channel: 'custom',
          endpoint: 'http://127.0.0.1:' + s.address().port + '/chat/completions',
          model: 'mock-model',
          authType: 'none',
          maxRetries: 0,
          timeoutMs: 5000
        },
        close: () => new Promise((r) => s.close(r))
      }));
    });
    try {
      const config = Object.assign({}, srv.config, { extraBody: '{"thinking":{"type":"disabled"}}' });
      await callChat(config, [{ role: 'user', content: 'hi' }], {});
      assert.strictEqual(seen.thinking.type, 'disabled');
      assert.strictEqual(seen.model, 'mock-model');
      assert.strictEqual(seen.messages.length, 1);
    } finally { await srv.close(); }
  });

  await t('非法 extraBody 直接报 CONFIG_INVALID', async () => {
    const srv = await mockServer(completion('{"ok":true}'));
    try {
      let err;
      try {
        await callChat(Object.assign({}, srv.config, { extraBody: 'not json' }),
          [{ role: 'user', content: 'hi' }], {});
      } catch (e) { err = e; }
      assert.ok(err instanceof LlmError);
      assert.strictEqual(err.code, 'CONFIG_INVALID');
    } finally { await srv.close(); }
  });

  console.log('\n[JSON 提取：推理模型脏输出]');

  const { extractJson, describeJsonFailure } = require('../src/llm');

  await t('思考文字中夹杂花括号时仍能提取正确 JSON', () => {
    const text = '让我分析一下学生的作答情况。这里需要考虑 {格式} 的问题。\n' +
      '最终答案如下：\n{"sheet":{"student_id":"001"},"items":[{"qid":"Q1","answer":"甲"}]}\n' +
      '以上是我的判断。';
    const out = extractJson(text);
    assert.ok(out, '应提取到 JSON');
    assert.strictEqual(out.items[0].qid, 'Q1');
    assert.strictEqual(out.sheet.student_id, '001');
  });

  await t('```json 代码块被思考文字包裹时能提取', () => {
    const text = '思考：先看看题目 {1} 的要点。\n```json\n{"items":[{"qid":"16","answer":"光合作用"}]}\n```\n思考完毕。';
    const out = extractJson(text);
    assert.ok(out);
    assert.strictEqual(out.items[0].answer, '光合作用');
  });

  await t('多个 JSON 对象时优先选含 items 的结果', () => {
    const text = '中间分析 {"thinking":"step1"} 然后输出 {"items":[{"qid":"Q1","answer":"对"}]} 结束';
    const out = extractJson(text);
    assert.ok(out);
    assert.ok(out.items, '应选带 items 的那个');
    assert.strictEqual(out.thinking, undefined);
  });

  await t('字符串值内含花括号不被误切', () => {
    const text = '前缀 {"items":[{"qid":"Q1","answer":"表达式 {x+1} 的值"}],"sheet":{}} 后缀';
    const out = extractJson(text);
    assert.ok(out);
    assert.strictEqual(out.items[0].answer, '表达式 {x+1} 的值');
  });

  await t('尾随逗号与全角符号能修复', () => {
    const text = '{"sheet"：{"student_name"："张三"，},"items"：[{"qid"："Q1",}],}';
    const out = extractJson(text);
    assert.ok(out, '应修复全角符号与尾随逗号');
    assert.strictEqual(out.sheet.student_name, '张三');
    assert.strictEqual(out.items[0].qid, 'Q1');
  });

  await t('外层数组包裹的 JSON 对象能提取', () => {
    const text = '[{"items":[{"qid":"Q1","answer":"是"}]}]';
    const out = extractJson(text);
    assert.ok(out);
    assert.ok(out.items);
  });

  await t('解析失败诊断能识别截断与括号不平衡', () => {
    const truncated = '思考中 {"items":[{"qid":"Q1","answer":"光合作用';
    const diag = describeJsonFailure(truncated);
    assert.ok(diag.openBraces > diag.closeBraces, '应检出花括号不平衡');
    assert.strictEqual(diag.looksTruncated, true);
    assert.strictEqual(diag.reason, 'truncated');
    assert.ok(diag.preview.indexOf('光合作用') >= 0);
  });

  await t('纯文本返回不会被误判为输出截断', () => {
    const plain = '这是一段超过五十个字的中文说明文字，里面没有任何 JSON 花括号，只是模型在解释它看到了什么，或者网关返回了提示页面信息。';
    const diag = describeJsonFailure(plain);
    assert.strictEqual(diag.openBraces, 0);
    assert.strictEqual(diag.closeBraces, 0);
    assert.strictEqual(diag.noJsonObject, true);
    assert.strictEqual(diag.plainTextLikely, true);
    assert.strictEqual(diag.looksTruncated, false);
    assert.strictEqual(diag.reason, 'no_json_object');
  });

  await t('代码块但没有 JSON 对象仍标记为未返回 JSON', () => {
    const diag = describeJsonFailure('```\n模型用文字列出了题目答案，但没有使用 JSON 格式。\n```');
    assert.strictEqual(diag.noJsonObject, true);
    assert.strictEqual(diag.hasFence, true);
    assert.strictEqual(diag.plainTextLikely, false);
    assert.strictEqual(diag.looksTruncated, false);
  });

  await t('思考过程泄漏到 content 时被识别为 reasoning_in_content', () => {
    const diag = describeJsonFailure('我们需要识别图片中答题卡内容。需要输出JSON。我们来看图像。左栏顶部有姓名和考号，需要仔细辨认手写。');
    assert.strictEqual(diag.reasoningLike, true);
    assert.strictEqual(diag.reason, 'reasoning_in_content');
    assert.strictEqual(diag.looksTruncated, false);
  });

  await t('完全没有 JSON 时返回 null', () => {
    assert.strictEqual(extractJson('这是一段没有任何 JSON 的说明文字'), null);
    assert.strictEqual(extractJson(''), null);
    assert.strictEqual(extractJson(null), null);
  });

  console.log('\n[停止阅卷：外部取消信号]');

  await t('已取消的 signal 立即抛 ABORTED，不发起请求', async () => {
    const controller = new AbortController();
    controller.abort();
    const srv = await mockServer(completion('不该被调用'));
    try {
      let code = '';
      try {
        await callChat(srv.config, [{ role: 'user', content: 'hi' }], { signal: controller.signal });
      } catch (e) { code = e.code; }
      assert.strictEqual(code, 'ABORTED');
    } finally { await srv.close(); }
  });

  await t('请求进行中取消能快速中止并抛 ABORTED', async () => {
    // 慢响应服务：收到请求后 3 秒才回，给中途取消留出窗口
    const srv = await new Promise((resolve) => {
      const s = http.createServer((req, res) => {
        setTimeout(() => {
          if (res.writableEnded) return;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(completion('迟到的结果')));
        }, 3000);
      });
      listenWithRetry(s, () => resolve({
        config: {
          channel: 'custom',
          endpoint: 'http://127.0.0.1:' + s.address().port + '/chat/completions',
          model: 'mock-model', authType: 'none', maxRetries: 2, timeoutMs: 10000
        },
        close: () => new Promise((r) => s.close(r))
      }));
    });
    const controller = new AbortController();
    const started = Date.now();
    let code = '';
    try {
      const p = callChat(srv.config, [{ role: 'user', content: 'hi' }], { signal: controller.signal });
      setTimeout(() => controller.abort(), 150);
      try { await p; } catch (e) { code = e.code; }
    } finally { await srv.close(); }
    const elapsed = Date.now() - started;
    assert.strictEqual(code, 'ABORTED', '取消后应抛 ABORTED');
    assert.ok(elapsed < 1500, '取消应快速返回，不应等慢响应或重试（实际 ' + elapsed + 'ms）');
  });

  await t('403 insufficient_quota 归为额度不足并透出平台原因，不再误报鉴权失败', async () => {
    const body = JSON.stringify({ error: { code: 'insufficient_quota', message: 'Your account has insufficient quota.' } });
    const err = classifyHttp(403, body);
    assert.strictEqual(err.code, 'QUOTA_EXCEEDED');
    assert.ok(err.message.includes('额度不足'), '应明确提示额度问题');
    assert.ok(err.message.includes('insufficient quota'), '应透出平台原始原因');
    assert.ok(!err.message.includes('请检查 API Key'), '不应再误导用户检查 Key');
    assert.strictEqual(err.details.status, 403);
    assert.ok(err.details.body.includes('insufficient_quota'));
  });

  await t('403 真正的 Key 错误仍归为 AUTH_FAILED', async () => {
    const err = classifyHttp(403, JSON.stringify({ error: { message: 'Invalid API key provided' } }));
    assert.strictEqual(err.code, 'AUTH_FAILED');
    assert.ok(err.message.includes('Invalid API key'));
  });

  await t('429 额度耗尽优先于限流，不触发重试', async () => {
    const err = classifyHttp(429, '{"error":{"message":"Credits exhausted"}}');
    assert.strictEqual(err.code, 'QUOTA_EXCEEDED');
  });

  await t('400 额度不足同样正确分类', async () => {
    assert.strictEqual(classifyHttp(400, 'insufficient_quota').code, 'QUOTA_EXCEEDED');
  });

  await t('非额度类 HTTP 错误保持原分类', async () => {
    assert.strictEqual(classifyHttp(429, 'rate limit').code, 'RATE_LIMITED');
    assert.strictEqual(classifyHttp(503, 'busy').code, 'SERVER_ERROR');
    assert.strictEqual(classifyHttp(404, 'not found').code, 'BAD_REQUEST');
  });

  // v1.7.7 审计 B1：内容审查与上下文超长都是 400，以前和「模型名写错」共用 BAD_REQUEST，
  // 而 BAD_REQUEST 在整批中断名单里——一份敏感卷会让整批停摆，续跑再撞同一堵墙。
  await t('内容审查拒绝单独成码（单卷属性，不算配置错误）', async () => {
    const en = classifyHttp(400, '{"error":{"code":"content_filter","message":"Your request was rejected by the content policy"}}');
    assert.strictEqual(en.code, 'CONTENT_FILTERED');
    const zh = classifyHttp(400, '请求包含敏感信息，已被内容审查拦截');
    assert.strictEqual(zh.code, 'CONTENT_FILTERED');
    assert.ok(zh.message.indexOf('本份答卷') >= 0, '文案要说明这是单份问题：' + zh.message);
  });

  await t('上下文超长单独成码，413 也归它', async () => {
    assert.strictEqual(classifyHttp(400, "This model's maximum context length is 8192 tokens").code, 'CONTEXT_TOO_LONG');
    assert.strictEqual(classifyHttp(400, 'input length and max_tokens exceed context length').code, 'CONTEXT_TOO_LONG');
    assert.strictEqual(classifyHttp(400, '请求超出上下文长度限制').code, 'CONTEXT_TOO_LONG');
    assert.strictEqual(classifyHttp(413, 'payload too large').code, 'CONTEXT_TOO_LONG');
  });

  await t('真正的请求错误仍归 BAD_REQUEST', async () => {
    assert.strictEqual(classifyHttp(400, 'invalid model name qwen-xxx').code, 'BAD_REQUEST');
    assert.strictEqual(classifyHttp(422, 'body missing field messages').code, 'BAD_REQUEST');
  });

  await t('新错误码不得进整批中断名单与接入拉黑名单', async () => {
    const fs = require('fs');
    const path = require('path');
    const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const pipe = fs.readFileSync(path.join(__dirname, '..', 'src', 'pipeline.js'), 'utf8');
    const fatal = srv.match(/const CHANNEL_FATAL_CODES = new Set\(\[[^\]]*\]\)/);
    const rule = pipe.match(/const RULE_FATAL_CODES = new Set\(\[[^\]]*\]\)/);
    assert.ok(fatal && rule, '两个名单的定义方式变了，请同步这条回归');
    assert.ok(!/CONTENT_FILTERED|CONTEXT_TOO_LONG/.test(fatal[0]), 'CHANNEL_FATAL_CODES 不得包含单卷属性错误码');
    assert.ok(!/CONTENT_FILTERED|CONTEXT_TOO_LONG/.test(rule[0]), 'RULE_FATAL_CODES 不得包含单卷属性错误码');
  });

  await t('实际 HTTP 403 响应经 callChat 后仍返回 QUOTA_EXCEEDED', async () => {
    const srv = await mockServer(
      { error: { code: 'insufficient_quota', message: 'quota exhausted for model qwen3.8-flash' } },
      403
    );
    try {
      let code = '';
      let message = '';
      try {
        await callChat(srv.config, [{ role: 'user', content: 'hi' }], { maxRetries: 0 });
      } catch (e) {
        code = e.code;
        message = e.message;
      }
      assert.strictEqual(code, 'QUOTA_EXCEEDED');
      assert.ok(message.includes('qwen3.8-flash'));
    } finally { await srv.close(); }
  });

  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
  process.exit(failed ? 1 : 0);
})();
