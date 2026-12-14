'use strict';

/**
 * 桌布壁纸与跟随取色（2.3.0）：
 *   · wallAccentFromPixels 纯函数：极端色过滤、有效像素护栏、色相回绕、聚类选桶、
 *     饱和度/明度映射落进预设七色设计语言区间；
 *   · loadWallpaper / removeWallpaper / setAccent('auto') 的状态守卫：
 *     存储消毒、无壁纸不进跟随、移壁纸回退进入前的人工色。
 * 全部在无头假 DOM 沙箱里跑，不开浏览器（与 export-order 同套路）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadApp } = require('./app-sandbox');

const { app, store } = loadApp();
// state 是 app.js 顶层 const，不进沙箱属性表；取引用后读写与页面同源（region-baseline 同款）。
const state = vm.runInContext('state', app);

function solid(w, h, rgb, a) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = rgb[0]; d[i * 4 + 1] = rgb[1]; d[i * 4 + 2] = rgb[2];
    d[i * 4 + 3] = a === undefined ? 255 : a;
  }
  return d;
}
function hueOfHex(hex) {
  const c = app.hexToRgb(hex);
  return app.rgbToHsl(c.r, c.g, c.b)[0];
}

test('纯灰壁纸取不到色：返回 null 保持原主题', () => {
  assert.equal(app.wallAccentFromPixels(solid(32, 18, [128, 128, 128]), 32, 18), null);
});

test('有效像素不足 8%（黑白为主）不动色', () => {
  const d = solid(32, 18, [16, 16, 16]);
  // 只点 2% 的彩色像素（32×18=576，12 个红点）
  for (let i = 0; i < 12; i++) { d[i * 4] = 220; d[i * 4 + 1] = 30; d[i * 4 + 2] = 30; d[i * 4 + 3] = 255; }
  assert.equal(app.wallAccentFromPixels(d, 32, 18), null);
});

test('全透明像素：按无有效色处理', () => {
  assert.equal(app.wallAccentFromPixels(solid(16, 9, [240, 40, 40], 0), 16, 9), null);
});

test('蓝色大图为蓝系，饱和度落进 0.16–0.34、明度接近预设档', () => {
  const hex = app.wallAccentFromPixels(solid(32, 18, [40, 90, 200]), 32, 18);
  assert.match(hex, /^#[0-9a-f]{6}$/);
  const hsl = app.rgbToHsl(app.hexToRgb(hex).r, app.hexToRgb(hex).g, app.hexToRgb(hex).b);
  assert.ok(hsl[0] > 0.55 && hsl[0] < 0.7, '色相应落在蓝段: ' + hsl[0]);
  // hex 只有 8bit 通道，钳到 0.34 再往返会有 ±0.01 量化噪声，边界按区间两端各放宽一档
  assert.ok(hsl[1] >= 0.15 && hsl[1] <= 0.35, '饱和度应被钳进设计语言区间: ' + hsl[1]);
  assert.ok(hsl[2] > 0.38 && hsl[2] < 0.54, '明度应对齐预设七色档位: ' + hsl[2]);
});

test('多数桶胜出：70% 蓝 + 30% 橙仍取蓝', () => {
  const w = 30; const h = 10;
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const blue = x < w * 0.7;
    d[i] = blue ? 40 : 210; d[i + 1] = blue ? 90 : 120; d[i + 2] = blue ? 200 : 30; d[i + 3] = 255;
  }
  const hsl = app.rgbToHsl(app.hexToRgb(app.wallAccentFromPixels(d, w, h)).r,
    app.hexToRgb(app.wallAccentFromPixels(d, w, h)).g, app.hexToRgb(app.wallAccentFromPixels(d, w, h)).b);
  assert.ok(hsl[0] > 0.55 && hsl[0] < 0.7, '应取多数蓝而没有被 30% 橙带偏: ' + hsl[0]);
});

test('色相回绕：0.97 与 0.03 的红混在一起不会被平均成绿', () => {
  const w = 30; const h = 10;
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const hue = x % 2 ? 0.97 : 0.03;
    const c = app.hslToRgb(hue, 0.8, 0.5);
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
  }
  const hex = app.wallAccentFromPixels(d, w, h);
  const hue = hueOfHex(hex);
  assert.ok(hue > 0.9 || hue < 0.1, '红端混合必须回到红，不能翻到绿(0.5)附近: ' + hue);
});

test('同输入同输出（取色可复现）', () => {
  const d = solid(24, 12, [200, 120, 40]);
  assert.equal(app.wallAccentFromPixels(d, 24, 12), app.wallAccentFromPixels(d, 24, 12));
});

test('hsl ↔ rgb 往返一致（取色数学的底座）', () => {
  for (const rgb of [[62, 142, 120], [168, 100, 95], [40, 90, 200]]) {
    const [h, s, l] = app.rgbToHsl(rgb[0], rgb[1], rgb[2]);
    const back = app.hslToRgb(h, s, l);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(back[i] - rgb[i]) <= 1, rgb + ' → ' + back);
  }
});

/* ---------------- 状态守卫（假 DOM 下走通路径） ---------------- */

test('loadWallpaper 消毒：非法 img/超界 dim 一律归位', () => {
  store['answer-sheet-grader.wallpaper.v1'] = JSON.stringify({
    img: 'data:text/html;base64,PHNjcmlwdD4=', dim: 999, prevAccent: 'x'.repeat(99), auto: 'not-a-hex'
  });
  app.loadWallpaper();
  assert.equal(state.wallpaper.img, '', '非 JPEG dataURL 一律丢弃');
  assert.ok(state.wallpaper.dim <= 60 && state.wallpaper.dim >= 0);
  assert.equal(state.wallpaper.auto, '');
});

test('无壁纸时 accent=auto 在装载时回退到进入前的人工色', () => {
  store['answer-sheet-grader.wallpaper.v1'] = JSON.stringify({ img: '', dim: 28, prevAccent: 'red', auto: '' });
  state.accent = 'auto';
  app.loadWallpaper();
  assert.equal(state.accent, 'red');
});

test('setAccent(auto) 无壁纸直接拒绝，有壁纸记录回退色', () => {
  state.wallpaper = { img: '', dim: 28, prevAccent: '', auto: '' };
  state.accent = 'jade';
  app.setAccent('auto');
  assert.equal(state.accent, 'jade', '没壁纸不许进入跟随态');
  state.wallpaper = { img: 'data:image/jpeg;base64,AA==', dim: 28, prevAccent: '', auto: '#3f8f78' };
  app.setAccent('auto');
  assert.equal(state.accent, 'auto');
  assert.equal(state.wallpaper.prevAccent, 'jade', '进入前应存下手选色用于回退');
});

test('removeWallpaper：清图清取色，跟随态回退人工色', () => {
  state.wallpaper = { img: 'data:image/jpeg;base64,AA==', dim: 30, prevAccent: 'blue', auto: '#4a8a91' };
  state.accent = 'auto';
  app.removeWallpaper();
  assert.equal(state.wallpaper.img, '');
  assert.equal(state.wallpaper.auto, '');
  assert.equal(state.accent, 'blue');
  assert.equal(state.wallpaper.prevAccent, '', '回退一次后清掉，避免下次串色');
});

test('accentBase 在 auto 态用取到的色，色丢了落回默认青绿', () => {
  state.wallpaper.auto = '#aa7a4d';
  assert.equal(app.accentBase('auto'), '#aa7a4d');
  state.wallpaper.auto = '';
  assert.equal(app.accentBase('auto'), '#3f8f78');
});
