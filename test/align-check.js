'use strict';
/**
 * 对齐引擎冒烟测试：生成带四角黑方块的合成卡（模板 + 歪斜/平移学生卡），
 * 走 Node 封装完整链路，断言对齐状态与相关系数。
 * 运行：node test/align-check.js
 */
const assert = require('assert');
// 断言计数由包装器给出：本套件收尾只 print 一句 prose「ALL PASS」，
// 门禁的汇总行正则抓不到数量，会被读成「跑完零断言」的假绿灯。
let passed = 0;
function eq(actual, expected, msg) { passed++; return assert.strictEqual(actual, expected, msg); }
function deepEq(actual, expected, msg) { passed++; return assert.deepStrictEqual(actual, expected, msg); }
function ok(value, msg) { passed++; return assert(value, msg); }
const fs = require('fs');
const path = require('path');
const os = require('os');

const align = require('../src/align');

const PY = path.join(__dirname, '..', 'vendor', 'align', 'align_engine.py');
const PYexe = path.join(__dirname, '..', '.venv-align', 'Scripts', 'python.exe');

function put(text) { process.stdout.write(text + '\n'); }

async function main() {
  const interp = fs.existsSync(PYexe) ? PYexe : 'python';
  const script = fs.readFileSync(PY, 'utf8');

  // 用 Python 场景生成器造图，输出 base64 JSON
  const gen = path.join(os.tmpdir(), 'wenyan-align-gen-' + process.pid + '.py');
  fs.writeFileSync(gen, `
import cv2, numpy as np, base64, json, sys
W,H = 900, 1200
def card(rot=0.0, dx=0, dy=0, with_marker=True, with_corners=True):
    img = np.full((H,W,3), 245, np.uint8)
    # 卡面内容：规则竖线 + 一些黑格，模拟填涂与文字
    for x in range(120, W-80, 90):
        cv2.line(img, (x,160), (x,H-160), (60,60,60), 6)
    for y in range(200, H-200, 110):
        cv2.line(img, (100,y), (W-100,y), (90,90,90), 5)
    for i in range(12):
        cx = 200 + (i%3)*220; cy = 260 + (i//3)*180
        cv2.rectangle(img, (cx,cy), (cx+48,cy+48), (40,40,40), -1)
    s = 60
    if with_corners:
        for (cx,cy) in [(s,s),(W-s,s),(W-s,H-s),(s,H-s)]:
            cv2.rectangle(img, (cx-s//2,cy-s//2), (cx+s//2,cy+s//2), (0,0,0), -1)
            if with_marker and cx==s and cy==s:
                cv2.circle(img, (cx,cy), 11, (255,255,255), -1)
    if rot:
        M = cv2.getRotationMatrix2D((W/2,H/2), rot, 1.0)
        img = cv2.warpAffine(img, M, (W,H), borderValue=(245,245,245))
    if dx or dy:
        M = np.float32([[1,0,dx],[0,1,dy]])
        img = cv2.warpAffine(img, M, (W,H), borderValue=(245,245,245))
    return img
def b64(img):
    ok,buf=cv2.imencode('.jpg',img,[int(cv2.IMWRITE_JPEG_QUALITY),95])
    if not ok: raise RuntimeError('encode failed')
    return base64.b64encode(buf.tobytes()).decode('ascii')
out = {
  'template': b64(card()),
  'good': b64(card(rot=1.5, dx=9, dy=-7)),
  'worn': b64(card(rot=0, dx=0, dy=0, with_marker=False)),
  'blank': b64(np.full((H,W,3), 245, np.uint8)),
  # 无方块系列：同版式、仅几像素平移 + 1 度内旋转，确保 ECC cc 在 0.90+ 量级
  'nocorner_template': b64(card(with_corners=False)),
  'nocorner_shift': b64(card(rot=0.6, dx=8, dy=-6, with_corners=False))
}
print(json.dumps(out))
`, 'utf8');

  const { execFileSync } = require('child_process');
  const raw = execFileSync(interp, [gen], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  fs.unlinkSync(gen);
  const fixtures = JSON.parse(raw.trim().split('\n').pop());

  put('[1] 引擎状态');
  const status = align.getAlignStatus({ python: interp, script: PY });
  put('    ' + JSON.stringify(status));
  eq(status.available, true, '引擎应可用');

  put('[2] 正常歪卡对齐');
  const good = await align.alignImages({
    template: fixtures.template,
    images: [fixtures.good],
    options: { minCorrelation: 0.85, maxSide: 1400 }
  }, { python: interp, script: PY });
  put('    ok=' + good.ok + ' status=' + good.items[0].status + ' cc=' + good.items[0].correlation);
  eq(good.ok, true);
  eq(good.items[0].status, 'ok', '轻微歪斜应对齐成功');
  ok(good.items[0].correlation >= 0.85, '相关系数应达阈值');
  ok(good.items[0].image && good.items[0].image.length > 1000, '应返回对齐图');

  put('[3] 无方向点卡（4 朝向尝试）');
  const worn = await align.alignImages({
    template: fixtures.template,
    images: [fixtures.worn],
    options: { minCorrelation: 0.85, maxSide: 1400 }
  }, { python: interp, script: PY });
  put('    status=' + worn.items[0].status + ' cc=' + worn.items[0].correlation);
  eq(worn.items[0].status, 'ok', '无方向点的正向卡应能对齐');

  put('[4] 无黑方块且内容不匹配 → 仍降级原图');
  const blank = await align.alignImages({
    template: fixtures.template,
    images: [fixtures.blank],
    options: { minCorrelation: 0.85, maxSide: 1400 }
  }, { python: interp, script: PY });
  const bi = blank.items[0];
  put('    status=' + bi.status + ' reason=' + bi.reason);
  eq(bi.status, 'fallback', '无方块且 ECC 不收敛应降级');
  ok(bi.image === fixtures.blank, '降级应回传原图');

  put('[5] 批量顺序稳定性');
  const batch = await align.alignImages({
    template: fixtures.template,
    images: [fixtures.good, fixtures.blank, fixtures.worn],
    options: { minCorrelation: 0.85, maxSide: 1400 }
  }, { python: interp, script: PY });
  eq(batch.items.length, 3);
  deepEq(batch.items.map(x => x.status), ['ok', 'fallback', 'ok']);
  put('    items=' + batch.items.map(x => x.status).join(','));

  put('[6] 无方块轻微偏移成功对齐（模板端 + 学生端）');
  const nc = await align.alignImages({
    template: fixtures.nocorner_template,
    images: [fixtures.nocorner_shift],
    options: { minCorrelation: 0.85, maxSide: 1400 }
  }, { python: interp, script: PY });
  put('    ok=' + nc.ok + ' ready=' + nc.templateReady + ' corners=' + JSON.stringify(nc.templateCorners)
    + ' status=' + nc.items[0].status + ' cc=' + nc.items[0].correlation);
  eq(nc.ok, true, '模板无方块不应报错退出');
  eq(nc.templateReady, true, '模板无方块仍应 ready');
  eq(nc.templateCorners, null, '模板无方块 corners 应为 null');
  eq(nc.items[0].status, 'ok', '同版式轻微偏移应跳过透视直接 ECC 成功');
  ok(nc.items[0].correlation >= 0.85, 'cc 应达 0.85 阈值');
  ok(nc.items[0].image && nc.items[0].image.length > 1000, '应返回对齐图');

  put('通过 ' + passed + ' 项，失败 0 项：ALL PASS');
}

main().catch(e => { console.error('FAIL', e); process.exitCode = 1; });
