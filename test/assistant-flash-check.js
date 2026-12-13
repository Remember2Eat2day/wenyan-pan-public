'use strict';

/**
 * qwen3.8-flash 助手兼容的真实浏览器验证（可选）。
 * 脚本自启模拟模型网关，验证：助手链路自动关闭思考且不携带 response_format、
 * 正常 JSON 正常回复、纯文字回复展示诊断块、全局配置不被改写。
 *
 *   node server.js --port 5205
 *   msedge --headless=new --remote-debugging-port=9343 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-assistant-flash http://127.0.0.1:5205/
 *   CDP_PORT=9343 APP_URL=http://127.0.0.1:5205/ node test/assistant-flash-check.js
 */
const http = require('http');
const CDP_PORT = Number(process.env.CDP_PORT || 9343);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5205/';
const MOCK_PORT = Number(process.env.MOCK_PORT || 5210);

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => resolve(JSON.parse(t)));
    }).on('error', reject);
  });
}

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.pending.has(msg.id)) { c.pending.get(msg.id)(msg); c.pending.delete(msg.id); }
    };
    return c;
  }
  send(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, (msg) => msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result));
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true
    });
    if (r.exceptionDetails) {
      throw new Error(String(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    }
    return r.result.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // 同结构脱敏样本：材料值里带未转义的半角双引号（1.2.28 修复的真实成因），文字为示例自拟。
  const BARE_QUOTE_CONTENT = '```json\n' + [
    '{',
    '  "reply": "已收到，正在按题号拆分材料与标准答案。",',
    '  "parsed": {',
    '    "qids": ["16（1）", "16（2）"],',
    '    "materials": {',
    '      "16（1）": "材料一  有司上议："渠成则田得溉，漕亦便。"上从之，发卒数万穿渠。",',
    '      "16（2）": "材料二  志书称"条理秩然，水无滞患"。"',
    '    },',
    '    "answers": {',
    '      "16（1）": "灌溉农田；便利漕运。（每点2分）",',
    '      "16（2）": "因地制宜。（4分）"',
    '    }',
    '  },',
    '  "memoryUpdate": null',
    '}',
    '```'
  ].join('\n');
  const mock = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const body = JSON.parse(b || '{}');
      const text = (body.messages || []).map((m) => m.content).join(' ');
      const summary = 'enable_thinking=' + String(body.enable_thinking) +
        ';response_format=' + String(Object.prototype.hasOwnProperty.call(body, 'response_format'));
      // 判定顺序不能反：助手的请求里带着上一轮的用户消息，先判 __PLAIN__ 会让后面的场景全部命中旧分支。
      const content = text.indexOf('__BARE__') >= 0
        ? BARE_QUOTE_CONTENT
        : text.indexOf('__PLAIN__') >= 0
          ? '我已了解你的需求，请继续。'
          : JSON.stringify({ reply: summary, parsed: null, memoryUpdate: null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise((r) => mock.listen(MOCK_PORT, r));

  const targets = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = targets.find((t) => t.type === 'page' && (t.url === APP_URL || t.url.startsWith('about:blank')))
    || targets.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await sleep(2000);
  await cdp.eval('(function(){try{localStorage.clear()}catch(e){}return true})()');
  await cdp.eval('location.reload()');
  await sleep(2200);

  let failures = 0;
  const check = (name, ok, detail) => {
    console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ' + detail : ''));
    if (!ok) failures++;
  };

  // 模拟用户全局配置里残留 response_format：助手链路应自行剔除
  await cdp.eval(`(function(){
    document.querySelector('.module-tab[data-module="assistant"]').click();
    state.channel = { channel:'custom', apiKey:'k', model:'qwen3.8-flash',
      endpoint:'http://127.0.0.1:${MOCK_PORT}/chat', timeoutMs:10000, maxRetries:0,
      extraBody:'{"response_format":{"type":"json_object"}}' };
    return true;
  })()`);

  const send = async (text) => {
    await cdp.eval(`(function(){
      const i = document.querySelector('#assistantInput');
      i.value = ${JSON.stringify(text)};
      document.querySelector('#btnAssistantSend').click();
      return true;
    })()`);
    await sleep(1400);
  };

  console.log('正常 JSON：请求参数正确、诊断块隐藏');
  await send('你好');
  let s = await cdp.eval(`(function(){
    const list = document.querySelectorAll('#assistantMessagesScroll .assistant-msg.bot .assistant-msg-text');
    const last = list[list.length-1];
    return { reply: last ? last.textContent : '',
      diagHidden: document.querySelector('#assistantDiagnostic').hidden,
      globalExtra: state.channel.extraBody };
  })()`);
  check('助手请求带 enable_thinking=false', s.reply.indexOf('enable_thinking=false') >= 0, s.reply);
  check('助手请求不带 response_format', s.reply.indexOf('response_format=false') >= 0, s.reply);
  check('全局配置未被改写', s.globalExtra.indexOf('response_format') >= 0, s.globalExtra);
  check('正常回复不显示诊断块', s.diagHidden === true, 'hidden=' + s.diagHidden);

  console.log('\n纯文字回复：显示可展开的诊断');
  await send('__PLAIN__ 你好');
  s = await cdp.eval(`(function(){
    const box = document.querySelector('#assistantDiagnostic');
    return { hidden: box.hidden, text: document.querySelector('#assistantDiagnosticBody').textContent,
      lastReply: Array.from(document.querySelectorAll('#assistantMessagesScroll .assistant-msg.bot .assistant-msg-text')).pop().textContent };
  })()`);
  check('纯文字回复原样展示', s.lastReply.indexOf('我已了解你的需求，请继续。') >= 0, s.lastReply);
  check('诊断块展开', s.hidden === false, 'hidden=' + s.hidden);
  check('诊断写明纯文字原因', s.text.indexOf('纯文字') >= 0 && s.text.indexOf('原文预览') >= 0, s.text);

  console.log('\n裸引号材料（1.2.28）：整份救回、不铺 JSON、生成草稿');
  // 题号硬过滤（1.2.1）会把批改区没有的题号整条丢弃，先建好对应题目再发。
  await cdp.eval(`(function(){
    state.grading.questions = [{ id: '16（1）', points: 6, standard: '' }, { id: '16（2）', points: 8, standard: '' }];
    return true;
  })()`);
  await send('__BARE__ 这是本场考试的材料与答案');
  s = await cdp.eval(`(function(){
    const last = Array.from(document.querySelectorAll('#assistantMessagesScroll .assistant-msg.bot .assistant-msg-text')).pop();
    const box = document.querySelector('#assistantDiagnostic');
    const copy = document.querySelector('#assistantDiagnosticCopy');
    const notice = document.querySelector('#assistantNotice');
    return { reply: last ? last.textContent : '', diagHidden: box.hidden,
      copyHidden: copy ? copy.hidden : null, notice: notice ? notice.textContent : '',
      drafts: (state.assistant.drafts || []).length,
      hasMaterial: (state.assistant.drafts || []).some((d) => String(d.material || '').indexOf('渠成则田得溉') >= 0) };
  })()`);
  check('回复是模型那句话而不是 JSON 原文',
    s.reply.indexOf('已收到，正在按题号拆分') >= 0 && s.reply.indexOf('materials') < 0, s.reply);
  check('救回来就不弹诊断块', s.diagHidden === true, 'hidden=' + s.diagHidden);
  check('复制按钮随之收起', s.copyHidden === true, 'hidden=' + s.copyHidden);
  check('材料进入待应用草稿', s.drafts >= 2 && s.hasMaterial, 'drafts=' + s.drafts);
  check('提示条报告草稿条数', s.notice.indexOf('草稿') >= 0, s.notice);

  cdp.ws.close();
  mock.close();
  console.log('\n失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
