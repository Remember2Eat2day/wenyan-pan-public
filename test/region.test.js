'use strict';

/**
 * 答题区标注（人工圈定）单元测试：node test/region.test.js
 *
 * 覆盖两条线：
 *   A) 前端标注核心（public/annotator.js）：归一化坐标、块顺序、模板、平移缩放
 *   B) 后端区域归位（src/pipeline.js 的 mergeRegionResults）：零推理归位、多块拼接
 */

const assert = require('assert');
const http = require('http');
const path = require('path');

const A = require(path.join(__dirname, '..', 'public', 'annotator.js'));
const { mergeRegionResults, ocrRegions, parseRegionNo } = require(path.join(__dirname, '..', 'src', 'pipeline.js'));

let passed = 0;
let failed = 0;
const pending = [];

function t(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (err) {
    failed++;
    console.log('  ✗ ' + name + '\n      ' + err.message);
  }
}

/** 异步用例：等待所有 Promise 后再输出汇总。 */
function ta(name, fn) {
  pending.push(Promise.resolve().then(fn).then(() => {
    passed++;
    console.log('  ✓ ' + name);
  }, (err) => {
    failed++;
    console.log('  ✗ ' + name + '\n      ' + (err && err.message ? err.message : String(err)));
  }));
}

/* ------------------------- A. 坐标与区域模型 ------------------------- */

console.log('\n[归一化坐标]');

t('像素矩形 → 归一化 → 像素 可往返', () => {
  const n = A.rectToNorm({ x: 200, y: 100, w: 400, h: 300 }, 1000, 800);
  assert.strictEqual(n.x, 0.2);
  assert.strictEqual(n.y, 0.125);
  assert.strictEqual(n.w, 0.4);
  assert.strictEqual(n.h, 0.375);
  const back = A.normToRect(n, 1000, 800);
  assert.strictEqual(Math.round(back.x), 200);
  assert.strictEqual(Math.round(back.y), 100);
  assert.strictEqual(Math.round(back.w), 400);
  assert.strictEqual(Math.round(back.h), 300);
});

t('归一化坐标被夹在 0~1（防止拖出画布）', () => {
  const n = A.rectToNorm({ x: -50, y: -20, w: 5000, h: 5000 }, 1000, 1000);
  assert.strictEqual(n.x, 0);
  assert.strictEqual(n.y, 0);
  assert.strictEqual(n.w, 1);
  assert.strictEqual(n.h, 1);
});

t('加边距后仍在画布内', () => {
  const p = A.padNorm({ x: 0.01, y: 0.02, w: 0.1, h: 0.1 }, 20, 1000, 1000);
  assert.ok(p.x >= 0 && p.y >= 0);
  assert.ok(p.x + p.w <= 1.0000001);
  assert.ok(p.y + p.h <= 1.0000001);
  assert.ok(p.w > 0.1);   // 边距确实加上了
});

t('矩形重叠比例计算正确', () => {
  const a = { x: 0, y: 0, w: 0.2, h: 0.2 };
  assert.strictEqual(A.overlapRatio(a, a), 1);
  assert.strictEqual(A.overlapRatio(a, { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }), 0);
  const half = A.overlapRatio(a, { x: 0.1, y: 0, w: 0.2, h: 0.2 });
  assert.ok(Math.abs(half - 0.5) < 1e-9);
});

console.log('\n[区域模型]');

t('createRegion 会夹紧坐标并保留页码', () => {
  const r = A.createRegion({ qid: '16', page: 2, norm: { x: -0.1, y: 0.5, w: 1.4, h: 0.2 } });
  assert.strictEqual(r.qid, '16');
  assert.strictEqual(r.page, 2);
  assert.strictEqual(r.x, 0);
  assert.strictEqual(r.w, 1);
});

t('同一题号的多块按标注顺序编号 part 1..n', () => {
  const list = [
    A.createRegion({ qid: '16', page: 1, norm: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 } }),
    A.createRegion({ qid: '17', page: 1, norm: { x: 0.3, y: 0.1, w: 0.1, h: 0.1 } }),
    A.createRegion({ qid: '16', page: 2, norm: { x: 0.5, y: 0.1, w: 0.1, h: 0.1 } })
  ];
  A.assignParts(list);
  const s16 = list.filter((r) => r.qid === '16');
  assert.deepStrictEqual(s16.map((r) => r.part), [1, 2]);
  assert.deepStrictEqual(s16.map((r) => r.partCount), [2, 2]);
  assert.strictEqual(list[1].part, 1);
  assert.strictEqual(list[1].partCount, 1);
});

t('groupByQid 保持首次出现顺序', () => {
  const list = [
    A.createRegion({ qid: '16', norm: { x: 0, y: 0, w: 0.1, h: 0.1 } }),
    A.createRegion({ qid: '17', norm: { x: 0, y: 0, w: 0.1, h: 0.1 } }),
    A.createRegion({ qid: '16', norm: { x: 0, y: 0, w: 0.1, h: 0.1 } })
  ];
  const g = A.groupByQid(list);
  assert.deepStrictEqual(g.map((x) => x.qid), ['16', '17']);
  assert.strictEqual(g[0].regions.length, 2);
});

t('missingQids 列出还没圈定的题', () => {
  const qs = [{ id: '16' }, { id: '17' }, { id: '18' }];
  const regions = [A.createRegion({ qid: '16', norm: { x: 0, y: 0, w: 0.1, h: 0.1 } })];
  assert.deepStrictEqual(A.missingQids(qs, regions), ['17', '18']);
  assert.deepStrictEqual(A.annotatedQids(qs, regions), ['16']);
});

console.log('\n[身份信息区]');

t('身份区使用独立的特殊标识', () => {
  assert.strictEqual(A.IDENTITY_QID, '__IDENTITY__');
  const id = A.createRegion({ qid: A.IDENTITY_QID, page: 2, norm: { x: 0.1, y: 0.02, w: 0.4, h: 0.08 } });
  assert.strictEqual(A.isIdentityRegion(id), true);
  assert.strictEqual(A.isIdentityRegion({ qid: '16' }), false);
});

t('身份区不参与 part 编号', () => {
  const list = [
    A.createRegion({ qid: A.IDENTITY_QID, page: 1, norm: { x: 0, y: 0, w: 0.3, h: 0.05 } }),
    A.createRegion({ qid: '16', page: 1, norm: { x: 0, y: 0.5, w: 0.2, h: 0.1 } })
  ];
  A.assignParts(list);
  assert.strictEqual(list[0].part, undefined);
  assert.strictEqual(list[0].partCount, undefined);
  assert.strictEqual(list[1].part, 1);
  assert.strictEqual(list[1].partCount, 1);
});

t('身份区不算未标注题目', () => {
  const qs = [{ id: '16' }, { id: '17' }];
  const regions = [
    A.createRegion({ qid: A.IDENTITY_QID, norm: { x: 0, y: 0, w: 0.2, h: 0.05 } }),
    A.createRegion({ qid: '16', norm: { x: 0, y: 0.5, w: 0.2, h: 0.1 } })
  ];
  assert.deepStrictEqual(A.missingQids(qs, regions), ['17']);
  assert.deepStrictEqual(A.annotatedQids(qs, regions), ['16']);
});

t('身份区随模板往返后仍可识别', () => {
  const tpl = A.makeTemplate({
    name: '历史卷',
    regions: [
      { qid: A.IDENTITY_QID, page: 1, x: 0.1, y: 0.02, w: 0.4, h: 0.08 },
      { qid: '16', page: 2, x: 0.1, y: 0.6, w: 0.3, h: 0.1 }
    ]
  });
  const restored = A.regionsFromTemplate(JSON.parse(JSON.stringify(tpl)));
  assert.strictEqual(A.identityRegions(restored).length, 1);
  assert.strictEqual(A.questionRegions(restored).length, 1);
});

t('pickIdentityRegion 优先取最靠前的身份页', () => {
  const regions = [
    A.createRegion({ qid: A.IDENTITY_QID, page: 2, norm: { x: 0.1, y: 0.02, w: 0.4, h: 0.08 } }),
    A.createRegion({ qid: A.IDENTITY_QID, page: 1, norm: { x: 0.1, y: 0.01, w: 0.4, h: 0.08 } })
  ];
  assert.strictEqual(A.pickIdentityRegion(regions).page, 1);
});

t('buildRegionPayload 绝不把身份区当答案提交', () => {
  const crops = [
    { region: A.createRegion({ qid: A.IDENTITY_QID, page: 1, norm: { x: 0, y: 0, w: 0.3, h: 0.05 } }), dataUrl: 'data:identity' },
    { region: A.createRegion({ qid: '16', page: 1, norm: { x: 0, y: 0.5, w: 0.2, h: 0.1 } }), dataUrl: 'data:answer' }
  ];
  const payload = A.buildRegionPayload(crops);
  assert.strictEqual(payload.length, 1);
  assert.strictEqual(payload[0].qid, '16');
  assert.strictEqual(payload[0].dataUrl, 'data:answer');
});

console.log('\n[整体微调]');

t('平移会移动所有区域并夹在画布内', () => {
  const list = [
    A.createRegion({ qid: '16', norm: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 } }),
    A.createRegion({ qid: '17', norm: { x: 0.9, y: 0.9, w: 0.1, h: 0.1 } })
  ];
  const moved = A.transformRegions(list, { dx: 0.05, dy: 0 });
  assert.ok(Math.abs(moved[0].x - 0.15) < 1e-9);
  assert.ok(Math.abs(moved[1].x - 0.95) < 1e-9);   // 0.9+0.05，未溢出
  const far = A.transformRegions(list, { dx: 0.5, dy: 0 });
  assert.strictEqual(far[1].x, 1);
  assert.strictEqual(far[1].w, 0.1);      // 尺寸不变
});

t('缩放以页面中心为基准', () => {
  const list = [A.createRegion({ qid: '16', norm: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } })];
  const s = A.transformRegions(list, { scale: 2, anchorX: 0.5, anchorY: 0.5 });
  assert.ok(Math.abs(s[0].x - 0.3) < 1e-9);
  assert.ok(Math.abs(s[0].w - 0.4) < 1e-9);
});

console.log('\n[模板]');

t('模板只保存归一化坐标，导出后可原样还原', () => {
  const regions = [
    A.createRegion({ qid: '16', page: 1, norm: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } }),
    A.createRegion({ qid: '16', page: 2, norm: { x: 0.5, y: 0.6, w: 0.2, h: 0.1 } })
  ];
  const tpl = A.makeTemplate({ name: '三栏卷', regions, thumb: 'data:image/jpeg;base64,AAA' });
  assert.strictEqual(tpl.name, '三栏卷');
  assert.strictEqual(tpl.regions.length, 2);
  assert.strictEqual(tpl.regions[0].x, 0.1);
  assert.strictEqual(tpl.regions[1].page, 2);

  const back = A.regionsFromTemplate(tpl);
  assert.strictEqual(back.length, 2);
  assert.strictEqual(back[0].qid, '16');
  assert.ok(Math.abs(back[0].w - 0.3) < 1e-9);
  assert.notStrictEqual(back[0].id, back[1].id);   // 每块都有独立 id，便于继续编辑
});

t('模板可按页取区域', () => {
  const tpl = A.makeTemplate({
    name: 'T',
    regions: [
      { qid: '16', page: 1, x: 0.1, y: 0.1, w: 0.1, h: 0.1 },
      { qid: '17', page: 2, x: 0.2, y: 0.2, w: 0.1, h: 0.1 }
    ]
  });
  assert.strictEqual(A.templatePageRegions(tpl, 1).length, 1);
  assert.strictEqual(A.templatePageRegions(tpl, 1)[0].qid, '16');
  assert.strictEqual(A.templatePageRegions(tpl, 2)[0].qid, '17');
});

t('模板套用到少页卡时自动忽略超出页数的区域', () => {
  const tpl = A.makeTemplate({
    name: 'T',
    regions: [
      { qid: '16', page: 1, x: 0.1, y: 0.1, w: 0.1, h: 0.1 },
      { qid: '17', page: 2, x: 0.2, y: 0.2, w: 0.1, h: 0.1 }
    ]
  });
  assert.strictEqual(A.templateRegionsForPages(tpl, 1).length, 1, '单页卡只套用第 1 页区域');
  assert.strictEqual(A.templateRegionsForPages(tpl, 1)[0].qid, '16');
  assert.strictEqual(A.templateRegionsForPages(tpl, 2).length, 2, '两页卡仍可完整套用');
});

t('模板 JSON 往返后仍然可用', () => {
  const tpl = A.makeTemplate({ name: 'X', regions: [{ qid: '1', page: 1, x: 0.1, y: 0.1, w: 0.1, h: 0.1 }] });
  const tpl2 = A.makeTemplate(JSON.parse(JSON.stringify(tpl)));
  assert.strictEqual(tpl2.regions.length, 1);
  assert.strictEqual(tpl2.regions[0].qid, '1');
});

console.log('\n[提交载荷]');

t('buildRegionPayload 按题号分组、组内按 part 排序', () => {
  const crops = [
    { region: { qid: '16', part: 2, page: 2 }, dataUrl: 'data:image/jpeg;base64,B' },
    { region: { qid: '16', part: 1, page: 1 }, dataUrl: 'data:image/jpeg;base64,A' },
    { region: { qid: '17', part: 1, page: 1 }, dataUrl: 'data:image/jpeg;base64,C' }
  ];
  const out = A.buildRegionPayload(crops);
  assert.strictEqual(out.length, 3);
  assert.deepStrictEqual(out.map((x) => x.qid), ['16', '16', '17']);
  assert.deepStrictEqual(out.map((x) => x.part), [1, 2, 1]);
  assert.deepStrictEqual(out.map((x) => x.partCount), [2, 2, 1]);
  assert.strictEqual(out[0].dataUrl, 'data:image/jpeg;base64,A');
  assert.strictEqual(out[1].dataUrl, 'data:image/jpeg;base64,B');
  assert.strictEqual(out[1].page, 2);
});

t('buildRegionPayload 丢弃没有图片的区域', () => {
  const out = A.buildRegionPayload([
    { region: { qid: '16', part: 1 }, dataUrl: '' },
    { region: { qid: '17', part: 1 }, dataUrl: 'data:image/jpeg;base64,C' }
  ]);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].qid, '17');
});

/* ------------------------- B. 后端零推理归位 ------------------------- */

console.log('\n[后端归位]');

const QUESTIONS = [
  { id: '16', type: 'exact', points: 4, standard: 'A' },
  { id: '17', type: 'exact', points: 4, standard: 'B' },
  { id: '18', type: 'exact', points: 4, standard: 'C' }
];

t('模型返回按 region 序号回传，归属完全由标注决定', () => {
  const regions = [
    { qid: '16', part: 1, partCount: 2, page: 1 },
    { qid: '16', part: 2, partCount: 2, page: 2 },
    { qid: '17', part: 1, partCount: 1, page: 1 }
  ];
  // 模型故意把内容"写错"：region 1 里写的是 17 的答案
  const results = [
    { regionIndex: 1, qid: '17', part: 1, partCount: 2, page: 1, answer: '属于16的第一块', confidence: 0.9 },
    { regionIndex: 2, qid: '16', part: 2, partCount: 2, page: 2, answer: '属于16的第二块', confidence: 0.8 },
    { regionIndex: 3, qid: '17', part: 1, partCount: 1, page: 1, answer: '属于17', confidence: 0.9 }
  ];
  const out = mergeRegionResults(results, regions, QUESTIONS);
  const i16 = out.items.find((i) => i.qid === '16');
  const i17 = out.items.find((i) => i.qid === '17');
  // 归位依据是标注（region 序号），不是模型写的 qid
  assert.strictEqual(i16.answer, '属于16的第一块\n属于16的第二块');
  assert.strictEqual(i17.answer, '属于17');
  assert.strictEqual(i16.merged, true);
  assert.strictEqual(i16.fragments, 2);
  assert.strictEqual(i16.regionCount, 2);
  assert.deepStrictEqual(i16.pages, [1, 2]);
});

t('同一题的多块按 part 顺序拼接（不按返回顺序）', () => {
  const regions = [
    { qid: '16', part: 1, partCount: 2, page: 1 },
    { qid: '16', part: 2, partCount: 2, page: 1 }
  ];
  const results = [
    { regionIndex: 2, qid: '16', part: 2, partCount: 2, page: 1, answer: '第二块', confidence: 0.9 },
    { regionIndex: 1, qid: '16', part: 1, partCount: 2, page: 1, answer: '第一块', confidence: 0.9 }
  ];
  const out = mergeRegionResults(results, regions, QUESTIONS);
  const i16 = out.items.find((i) => i.qid === '16');
  assert.strictEqual(i16.answer, '第一块\n第二块');
});

t('没圈定区域的题会被补空结果并标为待复核', () => {
  const regions = [{ qid: '16', part: 1, partCount: 1, page: 1 }];
  const results = [{ regionIndex: 1, qid: '16', part: 1, partCount: 1, page: 1, answer: '有作答', confidence: 0.9 }];
  const out = mergeRegionResults(results, regions, QUESTIONS);
  const missing = out.items.filter((i) => i.note === '未圈定答题区域');
  assert.strictEqual(missing.length, 2);
  assert.deepStrictEqual(missing.map((i) => i.qid).sort(), ['17', '18']);
  assert.ok(missing.every((i) => i.uncertain === true));
});

t('模型整批失败时，该区域进入"未归属"清单，不会静默丢失', () => {
  const regions = [
    { qid: '16', part: 1, partCount: 1, page: 1 },
    { qid: '17', part: 1, partCount: 1, page: 1 }
  ];
  const results = [{ regionIndex: 1, qid: '16', part: 1, partCount: 1, page: 1, answer: '读到了', confidence: 0.9 }];
  const out = mergeRegionResults(results, regions, QUESTIONS);
  assert.ok(out.unassigned.some((u) => u.qid === '17' && /没有返回内容/.test(u.note)));
});

t('模型返回了但内容为空：保留空答案与原提示，confidence=null（不再当 0 低把握）', () => {
  const regions = [{ qid: '16', part: 1, partCount: 1, page: 1 }];
  const results = [{ regionIndex: 1, qid: '16', part: 1, partCount: 1, page: 1, answer: '', confidence: 0, note: '模型未返回该区域的内容' }];
  const out = mergeRegionResults(results, regions, QUESTIONS);
  const i16 = out.items.find((i) => i.qid === '16');
  assert.strictEqual(i16.answer, '');
  assert.strictEqual(i16.confidence, null);
  assert.ok(/未返回/.test(i16.note));
});

t('标注了但模型没回的空块不会被误判为"整批失败"', () => {
  const regions = [
    { qid: '16', part: 1, partCount: 2, page: 1 },
    { qid: '16', part: 2, partCount: 2, page: 1 }
  ];
  const results = [
    { regionIndex: 1, qid: '16', part: 1, partCount: 2, page: 1, answer: '有', confidence: 0.9 },
    { regionIndex: 2, qid: '16', part: 2, partCount: 2, page: 1, answer: '', confidence: 0, note: '模型未返回该区域的内容' }
  ];
  const out = mergeRegionResults(results, regions, QUESTIONS);
  assert.strictEqual(out.unassigned.length, 0);
  assert.strictEqual(out.items.find((i) => i.qid === '16').fragments, 2);
});

/* ------------------------- C. 四个故障场景的回归 ------------------------- */

console.log('\n[故障回归：批次失败不误报未圈定]');

t('批次失败的结果带 failed 标记，不误报「未圈定答题区域」', () => {
  // 模拟 ocrRegions 在 catch 里为整批区域生成的显式失败结果
  const regions = [
    { qid: '16', part: 1, partCount: 1, page: 1, regionIndex: 1 },
    { qid: '17', part: 1, partCount: 1, page: 1, regionIndex: 2 }
  ];
  const results = [
    { regionIndex: 1, qid: '16', part: 1, partCount: 1, page: 1, answer: '', confidence: 0, note: '该批区域识别失败（限流）', failed: true },
    { regionIndex: 2, qid: '17', part: 1, partCount: 1, page: 1, answer: '', confidence: 0, note: '该批区域识别失败（限流）', failed: true }
  ];
  const onlyAnnotated = QUESTIONS.filter((q) => q.id === '16' || q.id === '17');
  const out = mergeRegionResults(results, regions, onlyAnnotated);
  const notAnnotated = out.items.filter((i) => /未圈定答题区域/.test(i.note));
  assert.strictEqual(notAnnotated.length, 0, '批次失败不能误报未圈定');
  assert.ok(out.items.every((i) => i.failed === true && i.uncertain === true));
  assert.ok(/识别失败/.test(out.items[0].note));
});

ta('ocrRegions 批次失败时会为该批每块区域生成结果（不静默丢弃）', async () => {
  // 用一个必然失败的 channel 触发 catch 分支
  const regions = [
    { qid: '16', part: 1, partCount: 1, page: 1, dataUrl: 'data:image/png;base64,AAAA' },
    { qid: '17', part: 1, partCount: 1, page: 1, dataUrl: 'data:image/png;base64,BBBB' }
  ];
  const channel = {
    channel: 'custom', baseUrl: 'http://127.0.0.1:1', endpoint: 'http://127.0.0.1:1/chat/completions',
    model: 'x', authType: 'none', timeoutMs: 300, maxRetries: 0, extraHeaders: ''
  };
  const out = await ocrRegions({ regions, channel, questions: QUESTIONS, batchSize: 8, concurrency: 1 });
  assert.ok(out.errors.length > 0, '应记录批次错误');
  assert.strictEqual(out.results.length, 2, '每块区域都应有一条显式结果');
  assert.ok(out.results.every((r) => r.failed === true));
  assert.ok(out.results.every((r) => /识别失败/.test(r.note)));
  assert.ok(out.results.every((r) => r.regionIndex >= 1));
});

console.log('\n[故障回归：区域序号非法不串题]');

t('parseRegionNo 拒绝 0 / 越界 / 非整数 / 空值', () => {
  assert.strictEqual(parseRegionNo(1, 3), 1);
  assert.strictEqual(parseRegionNo('2', 3), 2);
  assert.strictEqual(parseRegionNo(0, 3), 0);
  assert.strictEqual(parseRegionNo(4, 3), 0);
  assert.strictEqual(parseRegionNo(1.5, 3), 0);
  assert.strictEqual(parseRegionNo('', 3), 0);
  assert.strictEqual(parseRegionNo(undefined, 3), 0);
  assert.strictEqual(parseRegionNo(null, 3), 0);
});

ta('ocrRegions 遇到非法 region 序号时保留原文且不串到第 1 块', async () => {
  const reply = {
    choices: [{
      message: {
        content: JSON.stringify({
          results: [
            { region: 2, answer: '第十七题答案', confidence: 0.9 },
            { region: 99, answer: '不该串题', confidence: 0.8 }
          ]
        })
      },
      finish_reason: 'stop'
    }]
  };
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
  // Windows 保留端口段会让 listen(0) 随机报 EACCES：失败必须重试，否则整个套件静默挂死
  await new Promise((resolve, reject) => {
    let left = 8;
    const ok = () => { server.removeAllListeners('error'); resolve(); };
    const bad = (e) => {
      server.removeAllListeners('listening');
      if (left-- <= 0) return reject(e);
      setTimeout(() => { server.once('error', bad); server.once('listening', ok); server.listen(0, '127.0.0.1'); }, 80);
    };
    server.once('error', bad);
    server.once('listening', ok);
    server.listen(0, '127.0.0.1');
  });
  const port = server.address().port;
  const channel = {
    channel: 'custom',
    endpoint: 'http://127.0.0.1:' + port + '/chat/completions',
    model: 'mock', authType: 'none', timeoutMs: 1500, maxRetries: 0
  };
  const regions = [
    { qid: '16', part: 1, page: 1, dataUrl: 'data:image/png;base64,AAAA' },
    { qid: '17', part: 1, page: 1, dataUrl: 'data:image/png;base64,BBBB' }
  ];
  try {
    const out = await ocrRegions({ regions, channel, questions: QUESTIONS, batchSize: 8, concurrency: 1 });
    const q16 = out.results.find((r) => r.qid === '16');
    const q17 = out.results.find((r) => r.qid === '17');
    assert.ok(q16 && q17, '两块区域都应有结果');
    assert.ok(!/不该串题/.test(q16.answer), '非法序号不得串到第 1 块');
    assert.ok(/第十七题答案/.test(q17.answer), '合法序号应正常归位');
    assert.strictEqual(out.errors.length, 1, '非法序号应记入错误');
    assert.strictEqual(out.unassigned.length, 1, '非法序号内容应保留待人工核对');
    assert.ok(/99/.test(out.unassigned[0].qid));
    assert.ok(/第十七题答案/.test(q17.raw), '区域结果应带模型原始返回');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

console.log('\n[故障回归：题号族匹配]');

t('标注写主号 16，题清单配 16（1）/16（2）时能正确归位', () => {
  const questions = [{ id: '16（1）', type: 'exact', points: 5 }, { id: '16（2）', type: 'exact', points: 5 }];
  const regions = [{ qid: '16', part: 1, partCount: 1, page: 1, regionIndex: 1 }];
  const results = [{ regionIndex: 1, qid: '16', part: 1, partCount: 1, page: 1, answer: '光合作用', confidence: 0.9 }];
  const out = mergeRegionResults(results, regions, questions);
  const annotated = out.items.filter((i) => /未圈定答题区域/.test(i.note));
  assert.strictEqual(annotated.length, 0, '主号标注应覆盖整个题族，不能误报未圈定');
  const hit = out.items.find((i) => /光合作用/.test(i.answer));
  assert.ok(hit, '答案应保留');
  assert.ok(['16（1）', '16（2）'].indexOf(hit.qid) >= 0);
});

t('标注写 16（1）时，16（2）仍应被标为未圈定', () => {
  const questions = [{ id: '16（1）', type: 'exact', points: 5 }, { id: '16（2）', type: 'exact', points: 5 }];
  const regions = [{ qid: '16（1）', part: 1, partCount: 1, page: 1, regionIndex: 1 }];
  const results = [{ regionIndex: 1, qid: '16（1）', part: 1, partCount: 1, page: 1, answer: '第一问', confidence: 0.9 }];
  const out = mergeRegionResults(results, regions, questions);
  const missing = out.items.filter((i) => /未圈定答题区域/.test(i.note));
  assert.strictEqual(missing.length, 1);
  assert.strictEqual(missing[0].qid, '16（2）');
});

console.log('\n[故障回归：标注持久化键]');

t('稳定键由文件名与页数得出，与随机 groupId 无关', () => {
  // 直接复刻前端 annoKeyOf 的规则做契约校验
  function annoKeyOf(group) {
    const name = String(group.name || '').trim().replace(/\.[^.]+$/, '').toLowerCase();
    return name + '#' + Math.max(1, group.files ? group.files.length : 1);
  }
  const g1 = { id: 'S_OLD_RANDOM', name: '张三-01.png', files: [{}] };
  const g2 = { id: 'S_NEW_RANDOM', name: '张三-01.png', files: [{}] };
  assert.strictEqual(annoKeyOf(g1), annoKeyOf(g2), '重传同一文件后键必须不变');
  assert.notStrictEqual(annoKeyOf(g1), annoKeyOf({ name: '李四-01.png', files: [{}] }));
  assert.notStrictEqual(annoKeyOf(g1), annoKeyOf({ name: '张三-01.png', files: [{}, {}] }));
});

t('标注区旋转 90° 坐标精确变换且可复原', () => {
  const r = [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4, qid: '16' }];
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const cw = A.rotateRegions(r, 90)[0];
  assert.ok(near(cw.x, 0.4) && near(cw.y, 0.1) && near(cw.w, 0.4) && near(cw.h, 0.3), '顺时针90°公式');
  const ccw = A.rotateRegions(r, -90)[0];
  assert.ok(near(ccw.x, 0.2) && near(ccw.y, 0.6) && near(ccw.w, 0.4) && near(ccw.h, 0.3), '逆时针90°公式');
  const half = A.rotateRegions(r, 180)[0];
  assert.ok(near(half.x, 0.6) && near(half.y, 0.4) && near(half.w, 0.3) && near(half.h, 0.4), '180°公式');
  const back = A.rotateRegions(A.rotateRegions(r, 90), -90)[0];
  assert.ok(near(back.x, 0.1) && near(back.y, 0.2) && near(back.w, 0.3) && near(back.h, 0.4), '旋转可逆');
  let x = r; for (let i = 0; i < 4; i++) x = A.rotateRegions(x, 90);
  assert.ok(near(x[0].x, 0.1) && near(x[0].y, 0.2), '四次90°回到原位');
  assert.strictEqual(ccw.qid, '16', '旋转不改题号');
});

Promise.all(pending).then(() => {
  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
  process.exit(failed ? 1 : 0);
});
