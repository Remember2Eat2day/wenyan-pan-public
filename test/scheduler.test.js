'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { callChat } = require('../src/llm');
const { Scheduler, runMeasured } = require('../src/scheduler');

function channel(name, options = {}) {
  return { channel: 'custom', authType: 'none', model: name, baseUrl: 'https://' + name + '.invalid/v1', concurrency: 1, maxRetries: 0, ...options };
}
function ok() {
  return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 3 } }));
}

test('所有批次共享同一接口的上限，其他接口独立，统计不串卷', async (t) => {
  let running = 0, peak = 0, other = false;
  t.mock.method(global, 'fetch', async url => {
    if (url.includes('other')) other = running > 0;
    else { peak = Math.max(peak, ++running); await sleep(12); running--; }
    return ok();
  });
  const a = channel('same', { policy: { inputPrice: 1, outputPrice: 2 } });
  const [x, y] = await Promise.all([
    runMeasured(() => Promise.all([callChat(a, []), callChat({ ...a, model: 'two' }, [])])),
    runMeasured(() => callChat(channel('other'), []))
  ]);
  assert.equal(peak, 1);
  assert.equal(other, true);
  assert.equal(x.usage.calls, 2);
  assert.equal(x.usage.inputTokens, 20);
  assert.equal(x.usage.outputTokens, 6);
  assert.equal(x.usage.cost, 32 / 1e6);
  assert.equal(y.usage.calls, 1);
  assert.equal(y.usage.unpriced, 1);
});

test('滚动 RPM 和 TPM 均会限流，回填实际用量后释放队列', async () => {
  for (const limit of [{ rpm: 1 }, { tpm: 10 }]) {
    const scheduler = new Scheduler(50);
    const start = Date.now();
    const release = await scheduler.acquire('a', limit, 8);
    release(8);
    const done = await scheduler.acquire('a', limit, 8);
    assert.ok(Date.now() - start >= 45);
    done(2);
    if (limit.tpm) {
      const now = Date.now();
      const last = await scheduler.acquire('a', limit, 8);
      assert.ok(Date.now() - now < 40);
      last(8);
    }
  }
});

test('排队、重试等待均能立即取消，停止后不切换备用', async (t) => {
  const scheduler = new Scheduler();
  const release = await scheduler.acquire('x', { concurrency: 1 }, 5);
  const controller = new AbortController();
  const pending = scheduler.acquire('x', { concurrency: 1 }, 5, controller.signal);
  controller.abort();
  await assert.rejects(pending, { code: 'ABORTED' });
  release();
  let calls = 0;
  t.mock.method(global, 'fetch', async () => { calls++; return new Response('', { status: 503 }); });
  const c = channel('wait', { maxRetries: 2, policy: { retryDelayMs: 2000, backup: channel('backup') } });
  const stop = new AbortController();
  const promise = callChat(c, [], { signal: stop.signal });
  await sleep(10);
  stop.abort();
  await assert.rejects(promise, { code: 'ABORTED' });
  assert.equal(calls, 1);
});

test('暂时性错误退避后切备用，独立凭据，不在统计和日志中记录密钥或原始错误', async (t) => {
  const attempts = [], logs = [];
  t.mock.method(global, 'fetch', async (url, opts) => {
    attempts.push([JSON.parse(opts.body).model, opts.headers.Authorization]);
    return attempts.length < 3 ? new Response('private-response', { status: 429 }) : ok();
  });
  const c = channel('primary', { endpoint: 'https://primary.invalid/?key=private-url', authType: 'bearer', apiKey: 'private-key',
    maxRetries: 1, policy: { retryDelayMs: 2, backup: channel('backup') } });
  const { usage } = await runMeasured(() => callChat(c, [], { logger: m => logs.push(m) }));
  assert.deepEqual(attempts, [['primary', 'Bearer private-key'], ['primary', 'Bearer private-key'], ['backup', undefined]]);
  assert.equal(usage.errors.RATE_LIMITED, 2);
  assert.equal(usage.retries, 1);
  assert.equal(usage.fallbacks, 1);
  assert.equal(usage.calls, 3);
  assert.doesNotMatch(JSON.stringify({ usage, logs }), /private-/);
});

test('内容拦截不重试，不发往备用，保留单卷失败分类', async (t) => {
  let calls = 0;
  t.mock.method(global, 'fetch', async () => { calls++; return new Response('content_filter', { status: 400 }); });
  const c = channel('filter', { maxRetries: 1, policy: { backup: channel('backup') } });
  await assert.rejects(runMeasured(() => callChat(c, [])), e => e.usage.errors.CONTENT_FILTERED === 1);
  assert.equal(calls, 1);
});

test('路由只生成请求副本，演示模式保持离线，使用量汇总标明估算', () => {
  const state = { channelProfiles: [{ id: 'p', savedAt: 123, channel: channel('review', { apiKey: 'private-key' }) }] };
  const ctx = { state, window: {}, document: { addEventListener() {} }, localStorage: { getItem: () => JSON.stringify({ reviewMode: 'strict', reviewer: 'p', assistant: 'p' }) } };
  runInNewContext(readFileSync(require.resolve('../public/policy'), 'utf8'), ctx);
  const policy = ctx.window.WYPolicy;
  const c = channel('main');
  assert.equal(policy.route(c, 'assistant').model, 'review');
  assert.equal(policy.route(c, 'grading').reviewer.apiKey, 'private-key');
  assert.equal(policy.route({ channel: 'demo' }, 'assistant').channel, 'demo');
  assert.doesNotMatch(JSON.stringify([c, policy.fingerprint()]), /private-|review\.invalid/);
  assert.match(policy.summary([{ calls: 1, estimated: 1, unpriced: 1 }], 2, 1000), /估算.*剩余/);
});
test('16 次同接口请求模拟四份卷并行，实际峰值 4，返回缺失 usage 时标为估算', async (t) => {
  let peak = 0, running = 0;
  t.mock.method(global, 'fetch', async (_, opts) => {
    peak = Math.max(peak, ++running);
    const body = JSON.parse(opts.body);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.equal(body.reasoning_effort, 'medium');
    assert.equal(body.temperature, 0.3);
    await sleep(5);
    running--;
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }));
  });
  const c = channel('multi', { concurrency: 4, temperature: 0.3, policy: { jsonMode: true, reasoning: 'medium' } });
  const batch = await Promise.all(Array.from({ length: 4 }, () =>
    runMeasured(() => Promise.all(Array.from({ length: 4 }, () => callChat(c, [{ role: 'user', content: '文字' }]))))));
  assert.equal(peak, 4);
  for (const { usage } of batch) {
    assert.equal(usage.calls, 4);
    assert.equal(usage.estimated, 4);
    assert.ok(usage.inputTokens > 0);
  }
});

test('同一接口单个模型触发 RPM 时另一模型仍可调用，TPM 超出时立即报错', async () => {
  const scheduler = new Scheduler(1000);
  const c = new AbortController();
  const limit = { rpm: 1, model: 'a' };
  const release = await scheduler.acquire('x', limit, 10);
  release(10);
  const first = scheduler.acquire('x', limit, 10, c.signal);
  const other = await scheduler.acquire('x', { ...limit, model: 'b' }, 10);
  other(10);
  c.abort();
  await assert.rejects(first, { code: 'ABORTED' });
  await assert.rejects(scheduler.acquire('x', { tpm: 10 }, 11), { code: 'TPM_EXCEEDED' });
});

test('备用接入与识别接入独立，JSON/存档参数不改变主通道', () => {
  const profiles = ['q1', 'q2', 'other'].map(id => ({ id, channel: channel('same') }));
  const prefs = { limits: {
    q1: { rpm: 4 }, q2: { rpm: 1, backup: 'other' }, other: { inputPrice: 3 },
    recognition: { tpm: 7000 }
  }};
  const ctx = { state: { channelProfiles: profiles }, window: {}, document: { addEventListener() {} }, localStorage: { getItem: () => JSON.stringify(prefs) } };
  runInNewContext(readFileSync(require.resolve('../public/policy'), 'utf8'), ctx);
  const policy = ctx.window.WYPolicy;
  const c = channel('same', { recognition: { model: 'vision' } });
  assert.equal(policy.route(c, 'question', 'q2').policy.backup.policy.inputPrice, 3);
  assert.equal(policy.route(c, 'question', 'q2').policy.rpm, 1);
  assert.equal(policy.route(c, 'grading').policy.recognition.tpm, 7000);
  assert.equal(c.policy, undefined);
});
test('识别专用接入切换主机时请求不带原主机凭据、请求头或附加参数', () => {
  const ctx = { URL, state: { channelProfiles: [] }, window: {}, document: { addEventListener() {} }, localStorage: { getItem: () => null } };
  runInNewContext(readFileSync(require.resolve('../public/policy'), 'utf8'), ctx);
  const c = channel('main', { endpoint: 'https://main.invalid/custom', apiKey: 'main-key', extraBody: 'private-body',
    extraHeaders: 'private-header', recognition: { model: 'vision', baseUrl: 'https://other.invalid/', apiKey: 'vision-key' } });
  const result = ctx.window.WYPolicy.route(c, 'recognition');
  assert.equal(result.model, 'vision');
  assert.equal(result.apiKey, 'vision-key');
  assert.doesNotMatch(JSON.stringify(result), /private-|main-key|main.invalid/);
});
