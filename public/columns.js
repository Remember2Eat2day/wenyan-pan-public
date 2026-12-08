/* ============================================================
 * 答题卡「栏」检测（纯前端、确定性、无 AI 参与）
 * ============================================================ */

/**
 * 用「墨迹剖面」检测答题卡排了几栏。
 *
 * 原理：把图片缩到小画布，逐列统计「暗像素占比」（墨水密度）。
 *       栏与栏之间是几乎空白的「沟」，密度极低；栏内有字有框线，密度明显更高。
 *       找到足够宽、足够空白的沟，就能确定栏边界。
 *
 * 关键点：这一���是纯几何计算，同样的图片每次结果完全一致 —— 不像让模型自己
 * 判断"这是几栏"那样时灵时不灵。
 */

/** 分析用的最大宽度（再大只是变慢，不会更准）。 */
var COLUMN_ANALYSIS_WIDTH = 900;

/**
 * 判定「空白沟」的墨水密度上限 —— **相对**值。
 * 用固定绝对阈值会在字迹稀疏的卷子上失效（整页密度都很低 → 整页被当成空白），
 * 所以这里按本页实际墨迹水平自适应。
 */
var GUTTER_DENSITY_RATIO = 0.16;

/** 自适应阈值的下限（绝对值），避免页面白得离谱时误判。 */
var GUTTER_DENSITY_FLOOR = 0.0009;

/** 「空白沟」的最小宽度（占整页宽度的比例）。 */
var MIN_GUTTER_RATIO = 0.012;

/** 边缘多少比例以内的沟不算数（装订线、裁切白边）。 */
var EDGE_MARGIN_RATIO = 0.05;

/** 最多切几栏。 */
var MAX_COLUMNS = 5;

/** 每栏最小宽度（占整页宽度的比例），避免切出细长的噪声条。 */
var MIN_COLUMN_RATIO = 0.1;

/** 每栏至少要有这么多墨量（相对参考电平），否则认为这栏是空的、放弃切分。 */
var MIN_COLUMN_INK_RATIO = 0.12;

/**
 * 计算逐列墨水密度。
 * @returns {Float32Array} 长度 = 画布宽度，每项是 0~1 的暗像素占比
 */
function columnInkDensity(ctx, w, h) {
  var data = ctx.getImageData(0, 0, w, h).data;
  var dens = new Float32Array(w);
  for (var x = 0; x < w; x++) {
    var n = 0;
    for (var y = 0; y < h; y++) {
      var i = (y * w + x) * 4;
      // 灰度近似：白底黑字时 r=g=b，用任一通道判断亮度足够
      if (data[i] < 165 && data[i + 1] < 165 && data[i + 2] < 165) n++;
    }
    dens[x] = n / h;
  }
  return dens;
}

/** 滑动平均平滑，抹掉笔画造成的局部毛刺。 */
function smoothDensity(dens, w, radius) {
  var out = new Float32Array(w);
  for (var x = 0; x < w; x++) {
    var sum = 0, cnt = 0;
    for (var k = -radius; k <= radius; k++) {
      var i = x + k;
      if (i < 0 || i >= w) continue;
      sum += dens[i]; cnt++;
    }
    out[x] = sum / cnt;
  }
  return out;
}

/**
 * 检测栏边界。
 * @param {HTMLCanvasElement} canvas 已经把图片画进去的画布
 * @returns {Object} { count, cuts:[x...], confidence, gutterWidths, reason }
 *   cuts 是画布坐标系下的栏起点（cuts[0] 恒为 0）
 */
function detectColumnCuts(canvas) {
  var w = canvas.width;
  var h = canvas.height;
  var result = { count: 1, cuts: [0], confidence: 0, gutterWidths: [], reason: '未检测到栏间空白，按整页处理' };

  if (!w || !h || w < 120 || h < 120) return result;

  // 1) 缩到分析宽度
  var aw = Math.min(COLUMN_ANALYSIS_WIDTH, w);
  var ah = Math.max(1, Math.round(h * aw / w));
  var c = document.createElement('canvas');
  c.width = aw; c.height = ah;
  var actx = c.getContext('2d', { willReadFrequently: true });
  actx.drawImage(canvas, 0, 0, aw, ah);

  // 2) 墨水密度
  var dens = columnInkDensity(actx, aw, ah);
  dens = smoothDensity(dens, aw, Math.max(2, Math.round(aw * 0.006)));

  // 3) 自适应阈值：先测出本页的"文字电平"（最密集的一批列的均值），
  //    再按它的比例来判定"空白"。这样字迹稀疏的卷子也能正确识别。
  var sorted = Array.from(dens).sort(function (a, b) { return b - a; });
  var topN = Math.max(1, Math.round(sorted.length * 0.12));
  var ref = 0;
  for (var t = 0; t < topN; t++) ref += sorted[t];
  ref = ref / topN;
  if (ref < 0.0012) {
    return { count: 1, cuts: [0], confidence: 0, gutterWidths: [], reason: '页面几乎没有墨迹，按整页处理' };
  }
  var thresh = Math.max(GUTTER_DENSITY_FLOOR, ref * GUTTER_DENSITY_RATIO);

  // 4) 先求「墨迹外接框」，再**只在有墨的范围内部**找栏间空白。
  //    这一步很关键：答题卡左右常有较宽的白边（装订线、裁切余量），
  //    它们和"栏与栏之间的空白"长得一模一样，若不排除会被当成一条沟，
  //    凭空多切出一个空栏来。
  var firstInk = -1, lastInk = -1;
  for (var i = 0; i < aw; i++) {
    if (dens[i] >= thresh) {
      if (firstInk < 0) firstInk = i;
      lastInk = i;
    }
  }
  if (firstInk < 0) {
    return { count: 1, cuts: [0], confidence: 0, gutterWidths: [], reason: '页面几乎没有墨迹，按整页处理' };
  }

  // 5) 在外接框内部找空白沟（连续的低密度区间）
  var minGutterW = Math.max(6, Math.round(aw * MIN_GUTTER_RATIO));
  var innerGuard = aw * 0.01;
  var gutters = [];
  var runStart = -1;
  for (var x = firstInk; x <= lastInk; x++) {
    var blank = x < lastInk && dens[x] < thresh;
    if (blank && runStart < 0) runStart = x;
    if (!blank && runStart >= 0) {
      var len = x - runStart;
      var center = runStart + len / 2;
      if (len >= minGutterW && center > firstInk + innerGuard && center < lastInk - innerGuard) {
        gutters.push({ start: runStart, end: x, center: center, width: len });
      }
      runStart = -1;
    }
  }

  if (!gutters.length) return result;

  // 4) 保留最宽的若干条沟，且切出的每栏不能太窄
  gutters.sort(function (a, b) { return b.width - a.width; });
  var picked = [];
  for (var g = 0; g < gutters.length && picked.length < MAX_COLUMNS - 1; g++) {
    var cand = gutters[g];
    // 与已选沟太近就跳过，避免把一栏切成碎片
    var tooClose = false;
    for (var p = 0; p < picked.length; p++) {
      if (Math.abs(cand.center - picked[p].center) < aw * 0.06) { tooClose = true; break; }
    }
    if (!tooClose) picked.push(cand);
  }
  if (!picked.length) return result;
  picked.sort(function (a, b) { return a.center - b.center; });

  // 5) 校验：每栏宽度是否合理
  var bounds = [0];
  picked.forEach(function (p) { bounds.push(p.center); });
  bounds.push(aw);
  var minColW = aw * MIN_COLUMN_RATIO;
  for (var b = 1; b < bounds.length; b++) {
    if (bounds[b] - bounds[b - 1] < minColW) {
      return { count: 1, cuts: [0], confidence: 0, gutterWidths: [], reason: '切出的栏宽不均，按整页处理' };
    }
  }

  // 5b) 校验：每栏都得真的有墨（避免把空白边当成一栏切出来）
  for (var ci = 0; ci < bounds.length - 1; ci++) {
    var sum = 0;
    for (var xi = Math.floor(bounds[ci]); xi < Math.ceil(bounds[ci + 1]); xi++) {
      if (xi >= 0 && xi < aw) sum += dens[xi];
    }
    if (sum < ref * (bounds[ci + 1] - bounds[ci]) * MIN_COLUMN_INK_RATIO) {
      return { count: 1, cuts: [0], confidence: 0, gutterWidths: [], reason: '有栏位几乎空白，放弃切分按整页处理' };
    }
  }

  // 6) 换算回原画布坐标
  var scale = w / aw;
  var cuts = bounds.map(function (b) { return Math.round(b * scale); });
  cuts[0] = 0;
  cuts[cuts.length - 1] = w;

  var minGutterRatio = picked.reduce(function (m, p) { return Math.min(m, p.width / aw); }, 1);
  // 置信度：沟越宽越可信；同时要求至少两条沟才算多栏
  var confidence = Math.min(1, (minGutterRatio - MIN_GUTTER_RATIO) / 0.02 + 0.35);
  if (picked.length < 2) confidence = Math.min(confidence, 0.5);

  return {
    count: picked.length + 1,
    cuts: cuts,
    confidence: Math.round(confidence * 100) / 100,
    gutterWidths: picked.map(function (p) { return Math.round(p.width * scale); }),
    minGutterRatio: Math.round(minGutterRatio * 1000) / 1000,
    inkLevel: Math.round(ref * 10000) / 10000,
    reason: '检测到 ' + (picked.length + 1) + ' 栏（最窄栏间空白 ' + Math.round(minGutterRatio * 1000) / 10 + '% 页宽）'
  };
}

/**
 * 按切分点把画布裁成若干栏，每栏输出一个 JPEG dataURL。
 * @param {HTMLCanvasElement} canvas 工作画布（保留较高分辨率）
 * @param {Array<Number>} cuts 栏起点（画布坐标）
 * @param {Number} quality JPEG 质量
 * @returns {Array<String>} 各栏的 dataURL
 */
function cropColumnImages(canvas, cuts, quality) {
  var out = [];
  for (var i = 0; i < cuts.length - 1; i++) {
    var x0 = Math.max(0, Math.round(cuts[i]));
    var x1 = Math.min(canvas.width, Math.round(cuts[i + 1]));
    var cw = x1 - x0;
    if (cw < 20) continue;
    var col = document.createElement('canvas');
    col.width = cw;
    col.height = canvas.height;
    col.getContext('2d').drawImage(canvas, x0, 0, cw, canvas.height, 0, 0, cw, canvas.height);
    out.push(col.toDataURL('image/jpeg', quality || 0.9));
  }
  return out;
}

window.ColumnDetect = {
  detectColumnCuts: detectColumnCuts,
  cropColumnImages: cropColumnImages
};
