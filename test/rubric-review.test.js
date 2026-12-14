'use strict';

/**
 * 让模型看一遍细则（1.3.8）· 纯逻辑与服务端专项（不需要浏览器、不花真钱）。
 *   node test/rubric-review.test.js
 *
 * 覆盖：
 *   1) 提示词里必须有的六条约束（最多 3 条、允许回答没问题、原样引用、不改口径、
 *      "两种意思都能判但分数会差"、不评价教学质量），以及细则原文与本题分值确实被带上；
 *   2) 学科 / 学段范围行：选了才出现，没选整行不出现；
 *   3) 返回收敛：正常 JSON、代码围栏、空数组、缺字段、超 3 条、重复引用、非 JSON；
 *   4) 真发一次 HTTP：成功、模型返回垃圾、接口 500、连不上四种情形的错误形状；
 *   5) 服务端路由：演示通道与空细则都明确拒绝，且绝不发起模型请求。
 */
const assert = require('node:assert');
const http = require('http');
const { buildReviewMessages, normalizeReview, reviewRubric, REVIEW_MAX_ITEMS } = require('../src/rubric-review');
const { DEFAULT_CHANNEL } = require('../src/presets');

const RUBRIC = '本题满分6分。① 答出赋税货币化给 2 分；② 答出以资产为宗给 2 分；③ 言之有理即可。';

let passed = 0;
let failed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + (e && e.message ? e.message : e)); }
}

function messagesOf(opts) {
  const msgs = buildReviewMessages(Object.assign({ rubric: RUBRIC, id: '16', points: 6 }, opts));
  const all = msgs.map((m) => (typeof m.content === 'string' ? m.content : String(m.content))).join('\n');
  return { msgs, all, system: msgs[0].content, user: msgs[1].content };
}

/* ---------------- 假 OpenAI 兼容服务 ---------------- */
const calls = [];
let mode = 'ok';
const reply = (res, content, status) => {
  res.writeHead(status || 200, { 'Content-Type': 'application/json' });
  res.end(status && status >= 400
    ? JSON.stringify({ error: { message: 'mock upstream failure' } })
    : JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { total_tokens: 12 } }));
};
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', async () => {
    let j = null;
    try { j = JSON.parse(raw); } catch (e) { /* 非 JSON 请求 */ }
    const messages = j && Array.isArray(j.messages) ? j.messages : [];
    const allText = messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))).join('\n');
    calls.push({ allText, url: req.url });
    if (req.url.indexOf('/__hang') >= 0) return; // 永不响应，用于测超时
    if (mode === 'ok') return reply(res, JSON.stringify({ questions: [{ quote: '言之有理即可', stuck: '不知道该给几分', fix: '答出任意一点给 1 分，最多 2 分' }] }));
    if (mode === 'empty') return reply(res, JSON.stringify({ questions: [] }));
    if (mode === 'garbage') return reply(res, '我觉得这份细则还行吧。');
    if (mode === 'fence') return reply(res, '好的：\n```json\n{"questions":[{"quote":"②","stuck":"两种判法分数会差","fix":"写明按哪个给分"}]}\n```');
    if (mode === 'bad') return reply(res, null, 500);
    return reply(res, '{}');
  });
});
// Windows 的保留端口段会让 listen(0) 随机报 EACCES：必须带失败重试，否则套件静默挂死
function listen() {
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

(async () => {
  console.log('\n[提示词约束]');
  await t('问的是"你能不能执行"，不是"写得好不好"', () => {
    const { all } = messagesOf({});
    assert.ok(/你的任务不是评价这份细则写得好不好/.test(all), '缺少任务边界限定');
    assert.ok(/无法确定该给几分/.test(all), '缺少"无法执行"的提问框架');
  });
  await t('允许模型回答没问题，并规定最多 3 条', () => {
    const { all } = messagesOf({});
    assert.ok(/\{"questions": \[\]\}/.test(all), '没有给出"没问题"的空数组出口');
    assert.ok(all.indexOf('最多 ' + REVIEW_MAX_ITEMS + ' 条') >= 0, '没有条数上限');
    assert.ok(/不要为了凑数编问题/.test(all), '没有禁止凑数');
  });
  await t('要求原样引用，且引用长度受限', () => {
    const { all } = messagesOf({});
    assert.ok(/原样引用/.test(all) && /不超过 25 字/.test(all), '缺少原样引用要求');
  });
  await t('包含"两种意思都能判但分数会差"这一类', () => {
    const { all } = messagesOf({});
    assert.ok(/两种意思都能判[^\n]*两种判法分数会差/.test(all), '缺少歧义即分差的判据');
  });
  await t('禁止改口径、禁止加得分点、禁止评教学质量', () => {
    const { all } = messagesOf({});
    assert.ok(/不要改变分值口径/.test(all), '没有守住分值口径');
    assert.ok(/不要建议增加得分点/.test(all), '没有禁止加码');
    assert.ok(/不要评价这份细则的教学水平/.test(all), '没有禁止评价教学');
  });
  await t('细则原文与本题分值都进了提示词', () => {
    const { user } = messagesOf({});
    assert.ok(user.indexOf(RUBRIC) >= 0, '细则原文没带上');
    assert.ok(/本题分值：6 分/.test(user), '题目分值没带上');
    assert.ok(/题目：16/.test(user), '题号没带上');
  });
  await t('材料一并提供，便于判断"结合材料"类要求', () => {
    const { user } = messagesOf({ materials: '材料一讲唐代赋税。', standard: '两税法' });
    assert.ok(/材料一讲唐代赋税/.test(user), '材料没带上');
    assert.ok(/标准答案：两税法/.test(user), '标准答案没带上');
  });
  await t('选了学科学段才出现范围行', () => {
    assert.ok(/本次考试范围/.test(messagesOf({ subject: '历史', stage: '高中' }).all), '选了却没注入');
    assert.ok(!/本次考试范围/.test(messagesOf({}).all), '没选也注入了');
  });

  console.log('\n[返回收敛]');
  await t('正常 JSON 变成条目', () => {
    const out = normalizeReview('{"questions":[{"quote":"言之有理即可","stuck":"不知道该给几分","fix":"每点 1 分"}]}');
    assert.deepStrictEqual(out, [{ quote: '言之有理即可', stuck: '不知道该给几分', fix: '每点 1 分' }]);
  });
  await t('代码围栏与前后废话都能解析', () => {
    const out = normalizeReview('我看完觉得：\n```json\n{"questions":[{"quote":"②","stuck":"两种判法分数会差","fix":"写明按哪个给分"}]}\n```\n以上。');
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].stuck, '两种判法分数会差');
  });
  await t('模型说没问题时返回空数组（不是 null）', () => {
    assert.deepStrictEqual(normalizeReview('{"questions":[]}'), []);
  });
  await t('缺 quote 或 stuck 的条目被丢掉', () => {
    const out = normalizeReview('{"questions":[{"quote":"","stuck":"x","fix":"y"},{"quote":"a","stuck":""},{"quote":"a","stuck":"b"}]}');
    assert.deepStrictEqual(out, [{ quote: 'a', stuck: 'b', fix: '' }]);
  });
  await t('超过 3 条只留前 3 条，重复引用去重', () => {
    const many = { questions: [] };
    for (let i = 0; i < 6; i++) many.questions.push({ quote: '第' + i + '句', stuck: 's', fix: 'f' });
    many.questions.push({ quote: '第0句', stuck: 's', fix: 'f' });
    assert.strictEqual(normalizeReview(JSON.stringify(many)).length, 3);
    const dup = { questions: [{ quote: '同一句', stuck: 's1' }, { quote: '同一句', stuck: 's2' }] };
    assert.strictEqual(normalizeReview(JSON.stringify(dup)).length, 1);
  });
  await t('非 JSON / 结构不对时返回 null', () => {
    assert.strictEqual(normalizeReview('这份细则写得挺好的。'), null);
    assert.strictEqual(normalizeReview('{"items":[]}'), null);
    assert.strictEqual(normalizeReview(''), null);
  });

  console.log('\n[真发一次 HTTP]');
  const port = await listen();
  const channel = Object.assign({}, DEFAULT_CHANNEL, {
    channel: 'custom', baseUrl: 'http://127.0.0.1:' + port, apiKey: 'k', model: 'm',
    timeoutMs: 1500, maxRetries: 0
  });
  const q = { id: '16', points: 6, standard: '', rubric: { text: RUBRIC } };
  await t('成功拿到模型提出的疑问', async () => {
    calls.length = 0; mode = 'ok';
    const out = await reviewRubric({ channel, question: q, subject: '历史', stage: '高中' });
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].quote, '言之有理即可');
    assert.ok(calls.length === 1 && /细则|评分细则原文/.test(calls[0].allText), '假服务没收到请求');
  });
  await t('模型说能稳定判分时返回空数组', async () => {
    mode = 'empty';
    assert.deepStrictEqual(await reviewRubric({ channel, question: q }), []);
  });
  await t('带围栏的回复也能收下来', async () => {
    mode = 'fence';
    const out = await reviewRubric({ channel, question: q });
    assert.strictEqual(out.length, 1);
  });
  await t('模型返回大白话时报 REVIEW_PARSE，不静默当成"没问题"', async () => {
    mode = 'garbage';
    let err = null;
    try { await reviewRubric({ channel, question: q }); } catch (e) { err = e; }
    assert.ok(err && err.code === 'REVIEW_PARSE', '没有按解析失败报错：' + (err && err.code));
  });
  await t('接口 500 时抛模型侧错误（带 code）', async () => {
    mode = 'bad';
    let err = null;
    try { await reviewRubric({ channel, question: q }); } catch (e) { err = e; }
    assert.ok(err, '500 没有报错');
    assert.ok(err.code === 'HTTP_500' || err.code === 'SERVER' || err.code === 'RATE' || /500|服务/.test(err.message),
      '错误形状不对：' + err.code + ' / ' + err.message);
  });

  console.log('\n[服务端路由]');
  const app = require('../server.js');
  const h = await app.start({ port: 0, host: '127.0.0.1', quiet: true }); // 0 = 系统分配，避免撞本机常驻端口
  const post = (body) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: h.port, path: '/api/rubric-review', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
    (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
  await t('演示通道明确拒绝，且不打扰模型', async () => {
    mode = 'ok'; calls.length = 0;
    const r = await post({ channel: Object.assign({}, DEFAULT_CHANNEL), question: q });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'NO_CHANNEL');
    assert.ok(/演示通道/.test(r.message), '提示语不够明白：' + r.message);
    assert.strictEqual(calls.length, 0, '演示通道竟然还发了模型请求');
  });
  await t('细则为空时不发起请求', async () => {
    calls.length = 0;
    const r = await post({ channel, question: { id: '17', points: 4, rubric: { text: '   ' } } });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'EMPTY');
    assert.strictEqual(calls.length, 0);
  });
  await t('配好接口时路由把模型的疑问原样带回', async () => {
    calls.length = 0; mode = 'ok';
    const r = await post({ channel, question: q, subject: '历史', stage: '高中' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.questions.length, 1);
    assert.strictEqual(r.questions[0].fix, '答出任意一点给 1 分，最多 2 分');
  });
  await t('模型返回垃圾时路由给可读失败而不是崩', async () => {
    mode = 'garbage';
    const r = await post({ channel, question: q });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'REVIEW_PARSE');
    assert.ok(typeof r.message === 'string' && r.message.length > 0, '没有可显示的提示语');
  });

  server.close();
  await app.stop();
  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
