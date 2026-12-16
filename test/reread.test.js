'use strict';

/**
 * 2.9.x A：低置信度重读。
 * 只测纯函数/可注入 chat：needsReread 的触发条件、重读提示词、一致/差异两种结果。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/pipeline');
const { buildRegionRereadMessages } = require('../src/prompts');

test('needsReread：低置信 / note 看不清 / 含 □ / 失败 才重读', () => {
  assert.equal(P.needsReread({ confidence: 0.45, answer: 'x' }), true);
  assert.equal(P.needsReread({ confidence: 0.55, answer: 'x' }), false, '默认阈值 0.5，0.55 不触发');
  assert.equal(P.needsReread({ confidence: 0.9, answer: '正常答案' }), false);
  assert.equal(P.needsReread({ confidence: 0.9, answer: '正常答案', note: '字迹模糊' }), true);
  assert.equal(P.needsReread({ confidence: 0.9, answer: '这里有□字' }), true);
  assert.equal(P.needsReread({ confidence: 0.9, answer: '', failed: true }), true);
  assert.equal(P.needsReread({ confidence: 0, answer: '', note: '空白' }), false, '空答案（空白区）不重读');
  assert.equal(P.needsReread({ confidence: 0, answer: '', blankSkipped: true }), false);
});

test('阈值可配：needsReread 用传入阈值（高级设置 0–1）', () => {
  assert.equal(P.needsReread({ confidence: 0.6, answer: 'x' }, 0.5), false);
  assert.equal(P.needsReread({ confidence: 0.6, answer: 'x' }, 0.7), true);
  assert.equal(P.needsReread({ confidence: 0.6, answer: 'x' }, 0.6), false);
});

test('重读提示词：带第一次抄录、要求重新辨认、不许猜', () => {
  const m = buildRegionRereadMessages({
    region: { qid: '16（1）', dataUrl: 'data:x', rereadDataUrl: 'data:y' },
    previous: '旧文本', subject: '历史', stage: '高中'
  });
  const all = JSON.stringify(m);
  assert.ok(all.includes('第二次识读') && all.includes('旧文本') && all.includes('不要照抄'));
  assert.ok(all.includes('□'));
  assert.equal(m[1].content[1].image_url.url, 'data:y', '重读须用增强图');
});

test('rereadLowConfidenceRegions：只读可疑块；一致→置信度提高；差异→采用重读并标请核对', async () => {
  const calls = [];
  const chat = async (channel, messages, opts) => {
    const url = messages[1].content[1].image_url.url;
    calls.push(url);
    if (url === 'data:1e') return { content: 'A 旧文本' };       // 两次一致
    if (url === 'data:3e') return { content: 'C 新文本' };       // 有差异
    throw new Error('不应重读的区域：' + url);
  };
  const regResults = [
    { regionIndex: 1, qid: '16（1）', answer: 'A 旧文本', confidence: 0.4, note: '' },
    { regionIndex: 2, qid: '16（2）', answer: 'B 正确', confidence: 0.95, note: '' },
    { regionIndex: 3, qid: '17（1）', answer: 'C 旧', confidence: 0.6, note: '字迹模糊' },
    { regionIndex: 4, qid: '17（2）', answer: '', confidence: 0, note: '疑似空白，未发送模型', blankSkipped: true }
  ];
  const regions = [
    { regionIndex: 1, qid: '16（1）', dataUrl: 'data:1', rereadDataUrl: 'data:1e' },
    { regionIndex: 2, qid: '16（2）', dataUrl: 'data:2' },
    { regionIndex: 3, qid: '17（1）', dataUrl: 'data:3', rereadDataUrl: 'data:3e' },
    { regionIndex: 4, qid: '17（2）', dataUrl: 'data:4' }
  ];
  const logs = [];
  const stat = await P.rereadLowConfidenceRegions({
    regResults, regions,
    channel: { channel: 'custom', timeoutMs: 1000, maxRetries: 1 },
    logger: (m) => logs.push(m), chat
  });
  assert.equal(stat.candidates, 2, '低置信度/模糊的两块是候选，高置信与空白不算');
  assert.deepEqual(calls, ['data:1e', 'data:3e'], '重读必须用增强图，且只读可疑块');
  // 1：一致 → 置信度抬到 0.9，文本不变
  assert.equal(regResults[0].answer, 'A 旧文本');
  assert.equal(regResults[0].reread, 'same');
  assert.equal(regResults[0].confidence, 0.9);
  // 2：高置信不动
  assert.equal(regResults[1].confidence, 0.95);
  assert.equal(regResults[1].reread, undefined);
  // 3：差异 → 采用重读、留旧文本、置信度压低、note 标请核对
  assert.equal(regResults[2].answer, 'C 新文本');
  assert.equal(regResults[2].rereadBefore, 'C 旧');
  assert.equal(regResults[2].reread, 'changed');
  assert.ok(regResults[2].confidence <= 0.6);
  assert.ok(regResults[2].note.includes('低置信度重读：文本有差异，请核对'));
  assert.equal(stat.changed, 1);
  assert.ok(logs.some((m) => m.includes('低置信度重读完成')));
});

test('rereadLowConfidenceRegions：每卷最多 8 块；demo 通道不重读', async () => {
  const mk = (i) => ({ regionIndex: i, qid: 'q' + i, answer: '旧' + i, confidence: 0.3, note: '' });
  let n = 0;
  const chat = async () => { n++; return { content: '旧' }; };
  const regResults = Array.from({ length: 10 }, (_, i) => mk(i + 1));
  const regions = regResults.map((r) => ({ regionIndex: r.regionIndex, qid: r.qid, dataUrl: 'd' + r.regionIndex }));
  const stat = await P.rereadLowConfidenceRegions({ regResults, regions, channel: { channel: 'custom' }, chat });
  assert.equal(stat.candidates, 8);
  assert.equal(n, 8, '每卷最多 8 块');
  let d = 0;
  await P.rereadLowConfidenceRegions({ regResults, regions, channel: { channel: 'demo' }, chat: async () => { d++; return {}; } });
  assert.equal(d, 0, 'demo 通道不重读');
});

test('多块同题：空白块不传染置信度（17（1）一块空、一块有字 → 取有字块）', () => {
  const regions = [
    { qid: '17（1）', part: 1, partCount: 2, page: 1 },
    { qid: '17（1）', part: 2, partCount: 2, page: 1 }
  ];
  const regResults = [
    { regionIndex: 1, qid: '17（1）', part: 1, partCount: 2, page: 1, answer: '有字作答', confidence: 0.82, note: '' },
    { regionIndex: 2, qid: '17（1）', part: 2, partCount: 2, page: 1, answer: '', confidence: 0, note: '疑似空白，未发送模型', blankSkipped: true }
  ];
  const out = P.mergeRegionResults(regResults, regions, [{ id: '17（1）' }]);
  const it = out.items.find((x) => x.qid === '17（1）');
  assert.ok(it);
  assert.equal(it.answer, '有字作答');
  assert.equal(it.confidence, 0.82, '空白块的 0 不参与整题 min');
  assert.ok(it.note.includes('疑似空白，未发送模型'), '原提示保留');
  assert.equal(P.needsReread(it), false, '有字块把握 0.82 → 不进低置信度重读');
});

test('多块同题：两块都空白 → confidence 为 null（不是 0），提示保留，不进低置信度重读', () => {
  const regions = [
    { qid: '17（1）', part: 1, partCount: 2, page: 1 },
    { qid: '17（1）', part: 2, partCount: 2, page: 1 }
  ];
  const regResults = [1, 2].map((i) => ({
    regionIndex: i, qid: '17（1）', part: i, partCount: 2, page: 1,
    answer: '', confidence: 0, note: '疑似空白，未发送模型', blankSkipped: true
  }));
  const out = P.mergeRegionResults(regResults, regions, [{ id: '17（1）' }]);
  const it = out.items.find((x) => x.qid === '17（1）');
  assert.ok(it);
  assert.equal(it.confidence, null, '判空 = 没有把握数字，不是 0 分低置信度');
  assert.ok(it.note.includes('疑似空白，未发送模型'), '原提示保留');
  assert.equal(P.needsReread(it), false);
  assert.equal(P.needsReread({ answer: 'x', confidence: null, note: '' }), false, 'null 不能被 Number(null)=0 当低置信度');
  assert.equal(P.needsReread({ answer: 'x', confidence: 0.3, note: '' }), true, '真正的低置信度仍然会重读');
  const norm = P.normalizeItems([it], [{ id: '17（1）' }]);
  assert.equal(norm.items[0].confidence, null, 'normalizeItems 不能把 null 压回 0');
});
