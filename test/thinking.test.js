'use strict';

/**
 * 2.8.x 思考强度适配器单元测试：node test/thinking.test.js
 * 铁律：跟随默认=不发；认不出=不发；附加请求体手写的键不被覆盖。
 */
const assert = require('assert');
const T = require('../public/thinking.js');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); }
}

t('detectStyle：模型名与地址特征各归各家', () => {
  assert.equal(T.detectStyle('deepseek-reasoner', 'https://api.deepseek.com'), 'deepseek');
  assert.equal(T.detectStyle('gpt-5-mini', 'https://api.openai.com/v1'), 'openai');
  assert.equal(T.detectStyle('o4-mini', ''), 'openai');
  assert.equal(T.detectStyle('claude-sonnet-4-7', 'https://api.anthropic.com'), 'claude');
  assert.equal(T.detectStyle('qwen3-vl:8b', 'http://localhost:11434/v1'), 'ollama');
  assert.equal(T.detectStyle('Qwen4-35B-A3B-UD-Q4_K_XL', 'http://192.168.1.20:8080/v1'), 'qwen');
  assert.equal(T.detectStyle('gemini-3-flash', 'https://generativelanguage.googleapis.com/v1beta/openai'), 'gemini');
  assert.equal(T.detectStyle('llama-unknown-7b', 'http://10.8.0.5:8080/v1'), 'qwen');   // 内网地址归本地
  assert.equal(T.detectStyle('mystery-model', 'https://gateway.example.com/v1'), 'custom');
});

t('跟随默认（level 空）：任何风格都不发参数', () => {
  ['openai', 'deepseek', 'claude', 'qwen', 'ollama', 'gemini', 'custom'].forEach((s) => {
    const p = T.thinkPatch('', s);
    assert.deepEqual(p.patch, {}, s + ' 不该有参数');
    assert.deepEqual(p.strip, [], s + ' 不该剔参数');
  });
});

t('关闭：各家关法正确', () => {
  assert.deepEqual(T.thinkPatch('off', 'openai').patch, { reasoning_effort: 'minimal' });
  assert.deepEqual(T.thinkPatch('off', 'deepseek').patch, { thinking: { type: 'disabled' } });
  assert.deepEqual(T.thinkPatch('off', 'qwen').patch, { chat_template_kwargs: { enable_thinking: false } });
  assert.deepEqual(T.thinkPatch('off', 'ollama').patch, { think: false });
  assert.deepEqual(T.thinkPatch('off', 'claude').patch, {});
  assert.ok(T.thinkPatch('off', 'claude').note.includes('建议改用「低」'));
  assert.ok(T.thinkPatch('off', 'gemini').note.length > 0);
});

t('开档：OpenAI 直发档位、Ollama 三档、Qwen 折叠为开', () => {
  assert.deepEqual(T.thinkPatch('low', 'openai').patch, { reasoning_effort: 'low' });
  assert.deepEqual(T.thinkPatch('high', 'openai').patch, { reasoning_effort: 'high' });
  assert.deepEqual(T.thinkPatch('medium', 'ollama').patch, { think: 'medium' });
  assert.deepEqual(T.thinkPatch('low', 'qwen').patch, { chat_template_kwargs: { enable_thinking: true } });
  assert.ok(T.thinkPatch('high', 'qwen').note.includes('仅支持开'));
});

t('DeepSeek 开思考：thinking+effort，并剔除采样参数', () => {
  const p = T.thinkPatch('low', 'deepseek');
  assert.deepEqual(p.patch.thinking, { type: 'enabled' });
  assert.equal(p.patch.reasoning_effort, 'low');
  assert.deepEqual(p.strip, ['temperature', 'presence_penalty', 'frequency_penalty']);
  const q = T.thinkPatch('medium', 'deepseek');
  assert.equal(q.patch.reasoning_effort, 'high');   // 无中档，并入 high
});

t('Claude：adaptive+effort 且抬高最大 Token', () => {
  const p = T.thinkPatch('medium', 'claude');
  assert.deepEqual(p.patch.thinking, { type: 'adaptive' });
  assert.deepEqual(p.patch.output_config, { effort: 'medium' });
  assert.ok(p.raiseMax >= 6000);
});

t('custom 风格与未知风格：绝不盲发', () => {
  assert.deepEqual(T.thinkPatch('high', 'custom').patch, {});
  assert.ok(T.thinkPatch('high', 'custom').note.includes('附加请求体'));
  assert.deepEqual(T.thinkPatch('high', 'nonsense').patch, {});
});

t('clean：脏数据回落安全值', () => {
  assert.deepEqual(T.clean(null), { level: '', style: 'auto' });
  assert.deepEqual(T.clean({ level: 'ultra', style: 'x' }), { level: '', style: 'auto' });
  assert.deepEqual(T.clean({ level: 'high', style: 'deepseek' }), { level: 'high', style: 'deepseek' });
  assert.deepEqual(T.clean('junk'), { level: '', style: 'auto' });
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
