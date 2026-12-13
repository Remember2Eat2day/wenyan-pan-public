'use strict';

/**
 * 文砚阅卷助手单元测试：node test/assistant.test.js
 * 覆盖对话消息构造、结构化输出解析、记忆更新建议与演示通道。
 */
const assert = require('assert');
const A = require('../src/assistant');
const M = require('../public/memory-store.js');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

console.log('\n[对话消息]');
t('长期记忆与最近历史注入到消息中', () => {
  const msgs = A.buildAssistantMessages({
    memory: { habits: '习惯A', rules: '口径B' },
    history: [{ role: 'user', content: '上一句' }, { role: 'assistant', content: '上一答' }],
    message: '这一句'
  });
  assert.ok(msgs.length >= 5);
  assert.strictEqual(msgs[0].content, A.ASSISTANT_SYSTEM_PROMPT);
  assert.ok(msgs[1].content.indexOf('习惯A') >= 0);
  assert.ok(msgs[1].content.indexOf('口径B') >= 0);
  assert.strictEqual(msgs[msgs.length - 1].content, '这一句');
});

t('条目化记忆按类别注入并带条目 id', () => {
  const msgs = A.buildAssistantMessages({
    memory: { habits: '', rules: '', items: [
      { id: 'mem-a', category: 'qid', text: '小问单独建题', enabled: true },
      { id: 'mem-b', category: 'unclassified', text: '待归类内容', enabled: true },
      { id: 'mem-c', category: 'rule', text: '旧口径', enabled: false }
    ] },
    message: '你好'
  });
  const ctx = msgs[1].content;
  assert.ok(ctx.indexOf('【题号与归类】') >= 0);
  assert.ok(ctx.indexOf('小问单独建题') >= 0);
  assert.ok(ctx.indexOf('[id:mem-a]') >= 0);
  assert.ok(ctx.indexOf('待归类内容') < 0);
  assert.ok(ctx.indexOf('旧口径') < 0);
});

t('历史最多保留最近 20 轮', () => {
  const history = Array.from({ length: 30 }, (_, i) => ({ role: 'user', content: 'M' + i }));
  const msgs = A.buildAssistantMessages({ history, message: 'END' });
  const roles = msgs.map((m) => m.role);
  assert.strictEqual(roles.filter((r) => r === 'user').length, 21); // 20 条历史 + 当前消息
  assert.ok(msgs[msgs.length - 2].content === 'M29');
});

console.log('\n[结果解析]');
const good = JSON.stringify({
  reply: '我识别到第 16 题的材料与答案。',
  parsed: {
    qids: ['16（1）', '16(2)'],
    materials: { '16': '材料一……' },
    answers: { '16（1）': '答案A' },
    requirements: '意思对即可给分'
  },
  memoryUpdate: { habits: '以后先判照抄', rules: null }
});

t('合法 JSON 解析为结构化草稿与记忆建议', () => {
  const out = A.parseAssistantReply(good);
  assert.strictEqual(out.reply.indexOf('第 16 题') >= 0, true);
  assert.deepStrictEqual(out.parsed.qids, ['16（1）', '16(2)']);
  assert.strictEqual(out.parsed.materials['16'], '材料一……');
  assert.strictEqual(out.parsed.requirements, undefined, '即使模型返回总体要求，也必须忽略');
  assert.strictEqual(out.memoryUpdate.suggestions.length, 1);
  assert.strictEqual(out.memoryUpdate.suggestions[0].category, 'habit');
  assert.ok(out.memoryUpdate.suggestions[0].text.indexOf('以后先判照抄') >= 0);
});

t('助手输出格式与解析结果不含总体要求', () => {
  const prompt = A.buildAssistantMessages({ message: '16（1）材料：甲。标准答案：乙。' })
    .map((m) => m.content).join('\n');
  assert.ok(prompt.indexOf('严禁输出总体要求') >= 0, '提示词必须禁止总体要求字段');
  assert.ok(prompt.indexOf('"requirements"') < 0, '提示词输出格式不得再出现 requirements');
  const raw = JSON.stringify({
    reply: '好的',
    parsed: {
      qids: ['16（1）'],
      materials: { '16（1）': '甲' },
      answers: { '16（1）': '乙' },
      requirements: '整卷从宽'
    }
  });
  const out = A.parseAssistantReply(raw);
  assert.strictEqual(out.parsed.requirements, undefined, '解析器必须丢弃总体要求字段');
});

t('结构化记忆建议按动作与类别解析', () => {
  const raw = JSON.stringify({
    reply: '好的',
    parsed: null,
    memoryUpdate: { suggestions: [
      { action: 'add', category: 'material', text: '材料题先判照抄', reason: '新增' },
      { action: 'disable', targetId: 'mem-x', reason: '旧规则失效' },
      { action: 'delete', category: 'rule', text: '非法动作' }
    ] }
  });
  const out = A.parseAssistantReply(raw);
  assert.strictEqual(out.memoryUpdate.suggestions.length, 2);
  assert.strictEqual(out.memoryUpdate.suggestions[0].category, 'material');
  assert.strictEqual(out.memoryUpdate.suggestions[1].action, 'disable');
});

t('带代码围栏的 JSON 也能解析', () => {
  const out = A.parseAssistantReply('```json\n' + good + '\n```');
  assert.strictEqual(out.parsed.qids.length, 2);
});

t('普通聊天不会生成草稿或记忆更新', () => {
  const out = A.parseAssistantReply(JSON.stringify({ reply: '好的', parsed: null, memoryUpdate: null }));
  assert.strictEqual(out.reply, '好的');
  assert.strictEqual(out.parsed, null);
  assert.strictEqual(out.memoryUpdate, null);
});

t('返回空内容时给出兜底回复', () => {
  const out = A.parseAssistantReply('思考中……');
  assert.strictEqual(out.reply, '思考中……', '纯文字应原样还给老师，不再显示占位文案');
  assert.ok(out.diagnostics, '仍应带诊断说明未按 JSON 约定返回');
});
t('真正无内容时才回占位文案', () => {
  const out = A.parseAssistantReply('   ');
  assert.ok(out.reply.indexOf('未给出') >= 0);
});
t('纯文字长回复原样展示且不带结构化草稿（截图场景）', () => {
  const plain = '老师好！已为您提取第16、17、18题的题干材料、标准答案及评分要求，并按规则拆分为独立小题（16（1）~16（4）、17（1）~17（3）、18）。选择题部分已忽略。\n\n注意，您本次发送的内容中未包含16、17题的原始材料文本。';
  const out = A.parseAssistantReply(plain, {}, { finishReason: 'stop', messageKeys: 'role,content' });
  assert.strictEqual(out.reply, plain, '模型说的话必须展示出来');
  assert.strictEqual(out.parsed, null, '纯文字无结构化内容，草稿保持为空');
  assert.strictEqual(out.memoryUpdate, null);
  assert.ok(out.diagnostics, '应带诊断');
  assert.ok(['json_parse_failed', 'no_json_object'].indexOf(out.diagnostics.reason) >= 0, '诊断原因应为解析失败类：' + out.diagnostics.reason);
});
t('截断的 JSON 壳不展示，只给抠出来的那句回复', () => {
  const out = A.parseAssistantReply('{"reply": "好的", "parsed":');
  assert.strictEqual(out.reply, '好的', '1.2.28 起逐字段抢救会把 reply 抠出来');
  assert.ok(out.reply.indexOf('{') < 0 && out.reply.indexOf('"parsed"') < 0, '半截 JSON 结构不应原样显示');
});

console.log('\n[自定义分类]');
t('助手上下文列出自定义分类供模型归类', () => {
  const memory = M.normalizeMemory({ categories: [{ key: 'custom_x', label: '审题错因', builtin: false }] });
  const msgs = A.buildAssistantMessages({ memory, message: '记住' });
  const ctx = msgs[1].content;
  assert.ok(ctx.indexOf('【可选分类】') >= 0);
  assert.ok(ctx.indexOf('审题错因（key: custom_x）') >= 0);
});

t('助手按分类名称返回建议时安全映射回 key', () => {
  const memory = M.normalizeMemory({ categories: [{ key: 'custom_x', label: '审题错因', builtin: false }] });
  const raw = JSON.stringify({
    reply: '好的',
    parsed: null,
    memoryUpdate: { suggestions: [{ action: 'add', category: '审题错因', text: '错因归入审题不清' }] }
  });
  const out = A.parseAssistantReply(raw, memory);
  assert.strictEqual(out.memoryUpdate.suggestions[0].category, 'custom_x');
  const unknown = A.parseAssistantReply(raw.replace('审题错因', '不存在的分类'), memory);
  assert.strictEqual(unknown.memoryUpdate.suggestions[0].category, 'other');
});

console.log('\n[演示通道]');
t('演示通道能从文本里提取题号并给出记忆建议', () => {
  const out = A.demoAssistantChat({
    message: '16（1）标准答案是甲；以后历史题都按要点给分，记住。',
    memory: { habits: '原习惯' }
  });
  assert.strictEqual(out.demo, true);
  assert.ok(out.parsed.qids.indexOf('16（1）') >= 0);
  assert.strictEqual(out.memoryUpdate.suggestions.length, 1);
  assert.strictEqual(out.memoryUpdate.suggestions[0].action, 'add');
  assert.ok(out.memoryUpdate.suggestions[0].text.indexOf('记住') >= 0);
});

t('演示通道不把评分要求解析成总体要求', () => {
  const out = A.demoAssistantChat({
    message: '16（1）材料：甲。标准答案：乙。评分要求：意思对即可给分。'
  });
  assert.ok(out.parsed.qids.indexOf('16（1）') >= 0);
  assert.strictEqual(out.parsed.requirements, undefined);
  assert.ok(out.parsed.materials['16（1）'].indexOf('甲') >= 0);
  assert.ok(out.parsed.answers['16（1）'].indexOf('乙') >= 0);
});

console.log('\n[Flash 兼容与诊断]');
t('助手通道默认关闭思考，且不携带 response_format', () => {
  const out = A.buildAssistantChannel({ channel: 'custom', model: 'qwen3.8-flash',
    extraBody: '{"response_format":{"type":"json_object"}}' });
  const extra = JSON.parse(out.extraBody);
  assert.strictEqual(extra.enable_thinking, false);
  assert.ok(!Object.prototype.hasOwnProperty.call(extra, 'response_format'));
});

t('用户显式 enable_thinking:true 时尊重其选择', () => {
  const out = A.buildAssistantChannel({ channel: 'custom',
    extraBody: '{"enable_thinking":true,"temperature":0.3}' });
  const extra = JSON.parse(out.extraBody);
  assert.strictEqual(extra.enable_thinking, true);
  assert.strictEqual(extra.temperature, 0.3);
});

t('非法 extraBody 原样返回，由 callChat 统一报错', () => {
  const src = { channel: 'custom', extraBody: '{bad' };
  assert.strictEqual(A.buildAssistantChannel(src).extraBody, '{bad');
});

t('思考标签里的示例 JSON 不再盖掉最终 reply', () => {
  const raw = '<think>需要 reply 字段，例如 {"answer":"A"}</think>{"reply":"你好","parsed":null}';
  const out = A.parseAssistantReply(raw);
  assert.strictEqual(out.reply, '你好');
});

t('未闭合思考块被剥离，纯文字给出诊断', () => {
  const out = A.parseAssistantReply('<think>先判断题意…\n我理解为：', {}, { finishReason: 'length', messageKeys: 'role,content' });
  assert.ok(out.reply.indexOf('未给出') >= 0);
  assert.ok(out.diagnostics && out.diagnostics.reason === 'no_json_object');
  assert.ok(out.diagnostics.text.indexOf('finish_reason') < 0);
  assert.ok(out.diagnostics.text.indexOf('结束原因：length') >= 0);
  assert.ok(out.diagnostics.text.indexOf('返回字段：role,content') >= 0);
});

t('正常回复不带诊断字段', () => {
  const out = A.parseAssistantReply('{"reply":"好的","parsed":null}');
  assert.strictEqual(out.reply, '好的');
  assert.strictEqual(out.diagnostics, null);
});

console.log('\n[裸引号与逐字段抢救（1.2.28）]');
// 同结构脱敏用例：保留「值内裸半角引号 + 转义换行 + 全角小问题号 + ``` 围栏」这些关键特征，
// 材料文字为示例自拟，不使用任何真实试卷内容。
const F = '```';
const BARE_QUOTE_RAW = [
  F + 'json',
  '{',
  '  "reply": "已收到试卷与参考答案，正在按题号拆分材料与标准答案。",',
  '  "parsed": {',
  '    "qids": ["16（1）", "16（2）"],',
  '    "materials": {',
  '      "16（1）": "材料一  某郡旧时水患不断。有司上议："渠成则田得溉，漕亦便。"上从其议，发卒数万穿渠，三岁而通。\\n——摘编自《某水史稿》\\n\\n（1）根据材料一，指出开通漕渠的原因。（6分）",',
  '      "16（2）": "材料二  近代某城以陶土铺渠，又设分水池。志书称"条理秩然，水无滞患"。\\n——摘编自《某城建志》\\n\\n（2）根据材料二，归纳供水工程的特点。（8分）"',
  '    },',
  '    "answers": {',
  '      "16（1）": "灌溉农田；便利漕运；节省转输成本。（每点2分）",',
  '      "16（2）": "因地制宜；管理周密。（每点4分）"',
  '    }',
  '  },',
  '  "memoryUpdate": null',
  '}',
  F
].join('\n');

t('材料里的裸半角引号能整份救回，引号原样保留', () => {
  const out = A.parseAssistantReply(BARE_QUOTE_RAW, {}, { finishReason: 'stop', messageKeys: 'role,content' });
  assert.strictEqual(out.repairedQuotes, true, '应走引号修复这一层');
  assert.strictEqual(out.reply.indexOf('已收到'), 0);
  assert.strictEqual(out.diagnostics, null, '救回来了就不该再弹诊断');
  assert.deepStrictEqual(out.parsed.qids, ['16（1）', '16（2）']);
  assert.strictEqual(Object.keys(out.parsed.materials).length, 2);
  assert.strictEqual(Object.keys(out.parsed.answers).length, 2);
  assert.ok(out.parsed.materials['16（1）'].indexOf('渠成则田得溉') >= 0, '引文正文要留住');
  assert.ok(out.parsed.materials['16（1）'].indexOf('"') >= 0, '引号本身不能丢');
  assert.ok(out.parsed.materials['16（2）'].indexOf('answers') < 0, '不该把下一个段吞进来');
  assert.deepStrictEqual(out.losses, [], '全部取到就不该提示');
});

t('漏逗号时逐字段抢救，不再一题坏就整条回复作废', () => {
  const broken = BARE_QUOTE_RAW.replace('},\n    "answers"', '}\n    "answers"');
  assert.notStrictEqual(broken, BARE_QUOTE_RAW, '用例本身要构造成功');
  const out = A.parseAssistantReply(broken, {}, { finishReason: 'stop', messageKeys: 'role,content' });
  assert.ok(out.reply.indexOf('已收到') >= 0, 'reply 仍应拿到');
  assert.strictEqual(Object.keys(out.parsed.materials).length, 2, '两条材料都应抠出来');
  assert.strictEqual(Object.keys(out.parsed.answers).length, 2, '两条答案都应抠出来');
  assert.ok(out.parsed.materials['16（2）'].indexOf('answers') < 0);
  assert.ok(out.parsed.materials['16（2）'].indexOf('条理秩然') >= 0);
});

t('截断时列出没接住的题号', () => {
  const cut = BARE_QUOTE_RAW.slice(0, BARE_QUOTE_RAW.indexOf('"16（2）": "材料二'));
  const out = A.parseAssistantReply(cut, {}, { finishReason: 'length', messageKeys: 'role,content' });
  assert.ok(out.losses.length >= 1, '应给出未取到的题号：' + JSON.stringify(out.losses));
  assert.ok(out.losses.join('；').indexOf('16（2）') >= 0, '应点名 16（2）：' + JSON.stringify(out.losses));
  assert.ok(out.losses.join('；').indexOf('请手工填入') >= 0);
});

t('两层都失败时不把 JSON 铺进气泡', () => {
  const out = A.parseAssistantReply(F + 'json\n{ "reply"： 这不是合法的 JSON\n' + F);
  assert.strictEqual(out.reply, A.ASSISTANT_UNPARSABLE_REPLY, '应回占位文案而不是原样贴 JSON');
  assert.ok(out.reply.indexOf('未给出') >= 0, '占位文案沿用「未给出」措辞，界面与测试口径一致');
  assert.ok(out.diagnostics, '仍要带诊断');
});

t('诊断给出真实断点，预览放宽到 1200 字', () => {
  // 花括号配平但语法坏了（键后缺值），且整段没有 reply：两层都救不回，只能靠诊断说明断在哪
  const long = '{"memoryUpdate": null, "parsed": {"qids": ["16（1）"], "materials": {"16（1）": "'
    + '示例材料文字。'.repeat(120) + '"}, "answers": {}}, "reply": }';
  const out = A.parseAssistantReply(long, {}, { finishReason: 'stop', messageKeys: 'role,content' });
  assert.ok(out.diagnostics, '该用例应解析失败并给出诊断');
  assert.strictEqual(out.diagnostics.reason, 'json_parse_failed', '花括号配平时应落到解析失败分支：' + out.diagnostics.reason);
  assert.ok(out.diagnostics.text.indexOf('断点：第') >= 0, '诊断应带字符位置：' + out.diagnostics.text.slice(0, 80));
  assert.ok(out.diagnostics.text.indexOf('断点上下文：') >= 0, '诊断应带断点上下文');
  assert.ok(out.diagnostics.preview.length > 400, '预览应超过原来的 400 字，实际 ' + out.diagnostics.preview.length);
});

t('解析失败的占位不进入下一轮上下文', () => {
  const msgs = A.buildAssistantMessages({
    history: [{ role: 'assistant', content: A.ASSISTANT_UNPARSABLE_REPLY }, { role: 'user', content: '上一句提问' }],
    message: '这一句'
  });
  assert.strictEqual(msgs.filter((m) => m.content.indexOf('未给出可解析') >= 0).length, 0, '占位不应回传给模型');
  assert.ok(msgs.some((m) => m.content === '上一句提问'), '正常历史仍要保留');
});

t('正常回复不带修复与丢失标记', () => {
  const out = A.parseAssistantReply(JSON.stringify({ reply: '好的', parsed: null, memoryUpdate: null }));
  assert.strictEqual(out.repairedQuotes, false);
  assert.deepStrictEqual(out.losses, []);
});

console.log('\n[整段答案拆题模式]');
t('整段答案按题号拆成逐题草稿，不把同一段复制给所有题', () => {
  const out = A.demoAssistantChat({
    message: A.ASSISTANT_SPLIT_MARKER + '\n16.（1）甲\n16.（2）乙\n17. 丙'
  });
  assert.deepStrictEqual(out.parsed.qids, ['16（1）', '16（2）', '17']);
  assert.strictEqual(out.parsed.answers['16（1）'], '甲');
  assert.strictEqual(out.parsed.answers['16（2）'], '乙');
  assert.strictEqual(out.parsed.answers['17'], '丙');
  assert.ok(out.reply.indexOf('整段答案拆题模式') >= 0);
});

t('带材料/答案标签时逐题拆分到对应字段', () => {
  const out = A.demoAssistantChat({
    message: A.ASSISTANT_SPLIT_MARKER + '\n16（1）\n题干：光合作用\n标准答案：甲\n16（2）\n题干：呼吸作用\n标准答案：乙'
  });
  assert.deepStrictEqual(out.parsed.qids, ['16（1）', '16（2）']);
  assert.strictEqual(out.parsed.materials['16（1）'], '光合作用');
  assert.strictEqual(out.parsed.answers['16（1）'], '甲');
  assert.strictEqual(out.parsed.materials['16（2）'], '呼吸作用');
  assert.strictEqual(out.parsed.answers['16（2）'], '乙');
});

t('没有标记时不走拆题分支，老演示逻辑仍可用', () => {
  const out = A.demoAssistantChat({ message: '16（1）材料：光合作用\n标准答案：甲' });
  assert.ok(out.parsed && out.parsed.qids.length >= 1);
  assert.ok(out.reply.indexOf('整段答案拆题模式') < 0);
});

async function ta(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

(async () => {
  const http = require('http');
  console.log('\n[助手真实 HTTP 调用]');
  await ta('助手请求自动带 enable_thinking:false，不带 response_format', async () => {
    let seen = null;
    const srv = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => {
        seen = JSON.parse(b);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '{"reply":"已收到","parsed":null}', finish_reason: 'stop' } }] }));
      });
    });
    await new Promise((r) => srv.listen(0, r));
    try {
      const out = await A.assistantChat({ channel: { channel: 'custom', apiKey: 'k', model: 'qwen3.8-flash',
        endpoint: 'http://127.0.0.1:' + srv.address().port + '/chat', maxRetries: 0 }, message: '你好' });
      assert.strictEqual(out.reply, '已收到');
      assert.strictEqual(seen.enable_thinking, false);
      assert.ok(!Object.prototype.hasOwnProperty.call(seen, 'response_format'));
    } finally { await new Promise(resolve => srv.close(resolve)); }
  });

  await ta('纯文字回复能拿到可用于界面的诊断', async () => {
    const srv = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '我已了解你的需求', finish_reason: 'stop' } }] }));
      });
    });
    await new Promise((r) => srv.listen(0, r));
    try {
      const out = await A.assistantChat({ channel: { channel: 'custom', apiKey: 'k', model: 'qwen3.8-flash',
        endpoint: 'http://127.0.0.1:' + srv.address().port + '/chat', maxRetries: 0 }, message: '你好' });
      assert.strictEqual(out.reply, '我已了解你的需求', '纯文字回复应原样展示');
      assert.ok(out.diagnostics && out.diagnostics.text.indexOf('纯文字') >= 0);
      assert.ok(out.diagnostics.text.indexOf('原文预览：我已了解你的需求') >= 0);
    } finally { await new Promise(resolve => srv.close(resolve)); }
  });

  console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
  process.exitCode = failed ? 1 : 0;
})();
