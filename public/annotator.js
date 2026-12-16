/* ============================================================
 * 答题区标注器 · 核心逻辑（纯函数，浏览器与 Node 均可运行）
 *
 * 设计要点：
 *  1) 所有区域坐标一律使用**归一化坐标**（0~1，相对整页图），
 *     这样同一份标注可以套用到不同分辨率、不同尺寸的答题卡上；
 *  2) 一个题号可以对应多块区域（例如 16 的答案被栏位切成左栏底部 + 中栏顶部），
 *     块与块之间用 part / partCount 标明顺序，识别后按顺序拼接；
 *  3) 区域是「答题卡模板」的属性：画一次存成模板，可套用到整批甚至下一个班。
 * ============================================================ */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AnnotatorCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MIN_SIZE = 0.004;   // 归一化最小边长（小于此值视为误点击）
  var EPS = 1e-9;
  // 身份信息区是老师手动圈定的特殊区域：只用来读年级/班级/姓名，
  // 绝不参与题目归位、part 编号或答案拼接。
  var IDENTITY_QID = '__IDENTITY__';

  /* ------------------------- 基础工具 ------------------------- */

  function num(v, dflt) {
    var n = Number(v);
    return Number.isFinite(n) ? n : (dflt === undefined ? 0 : dflt);
  }

  function clamp01(v) {
    var n = num(v, 0);
    if (n < 0) return 0;
    if (n > 1) return 1;
    return n;
  }

  /** 生成一个短且稳定的区域 id。 */
  function makeId(prefix) {
    return (prefix || 'R') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  /** 是否是老师手动圈定的身份信息区。 */
  function isIdentityRegion(r) {
    return String((r && r.qid) || '').trim() === IDENTITY_QID;
  }

  /** 只取身份信息区。 */
  function identityRegions(regions) {
    return (regions || []).filter(isIdentityRegion);
  }

  /** 只取题目答案区（排除身份信息区）。 */
  function questionRegions(regions) {
    return (regions || []).filter(function (r) { return !isIdentityRegion(r); });
  }

  /** 取一份答题卡里最先出现的身份区（按页码、纵向位置排序）。 */
  function pickIdentityRegion(regions) {
    return identityRegions(regions).slice().sort(function (a, b) {
      var pa = Math.max(1, num(a.page, 1));
      var pb = Math.max(1, num(b.page, 1));
      if (pa !== pb) return pa - pb;
      return num(a.y, 0) - num(b.y, 0);
    })[0] || null;
  }

  /* ------------------------- 归一化坐标 ------------------------- */

  /**
   * 把像素矩形转成归一化矩形。
   * @param {Object} rect {x,y,w,h} 像素
   * @param {Number} width  图宽
   * @param {Number} height 图高
   */
  function rectToNorm(rect, width, height) {
    var w = num(width, 0) || 1;
    var h = num(height, 0) || 1;
    var x = num(rect && rect.x, 0);
    var y = num(rect && rect.y, 0);
    var rw = num(rect && rect.w, 0);
    var rh = num(rect && rect.h, 0);
    return {
      x: clamp01(x / w),
      y: clamp01(y / h),
      w: clamp01(rw / w),
      h: clamp01(rh / h)
    };
  }

  /** 归一化矩形 → 像素矩形（按给定尺寸）。 */
  function normToRect(norm, width, height) {
    var w = num(width, 0) || 1;
    var h = num(height, 0) || 1;
    return {
      x: num(norm && norm.x, 0) * w,
      y: num(norm && norm.y, 0) * h,
      w: num(norm && norm.w, 0) * w,
      h: num(norm && norm.h, 0) * h
    };
  }

  /** 归一化矩形加边距（防止裁掉手写笔画）。 */
  function padNorm(norm, padPx, width, height) {
    var w = num(width, 0) || 1;
    var h = num(height, 0) || 1;
    var px = num(padPx, 0) / w;
    var py = num(padPx, 0) / h;
    var x = clamp01(num(norm.x, 0) - px);
    var y = clamp01(num(norm.y, 0) - py);
    var x2 = clamp01(num(norm.x, 0) + num(norm.w, 0) + px);
    var y2 = clamp01(num(norm.y, 0) + num(norm.h, 0) + py);
    return { x: x, y: y, w: x2 - x, h: y2 - y };
  }

  /** 面积（归一化单位）。 */
  function areaOf(norm) {
    return num(norm && norm.w, 0) * num(norm && norm.h, 0);
  }

  /** 两个归一化矩形是否重叠（交集面积 / 较小面积）。 */
  function overlapRatio(a, b) {
    if (!a || !b) return 0;
    var x1 = Math.max(num(a.x), num(b.x));
    var y1 = Math.max(num(a.y), num(b.y));
    var x2 = Math.min(num(a.x) + num(a.w), num(b.x) + num(b.w));
    var y2 = Math.min(num(a.y) + num(a.h), num(b.y) + num(b.h));
    if (x2 <= x1 || y2 <= y1) return 0;
    var inter = (x2 - x1) * (y2 - y1);
    var small = Math.min(areaOf(a), areaOf(b)) || EPS;
    return inter / small;
  }

  /* ------------------------- 区域模型 ------------------------- */

  /**
   * 新建一个区域。
   * @param {Object} o {qid, norm:{x,y,w,h}, page, note}
   */
  function createRegion(o) {
    o = o || {};
    var norm = o.norm || {};
    return {
      id: o.id || makeId('R'),
      qid: String(o.qid || '').trim(),
      page: Math.max(1, Math.round(num(o.page, 1))),
      x: clamp01(num(norm.x, 0)),
      y: clamp01(num(norm.y, 0)),
      w: clamp01(num(norm.w, 0)),
      h: clamp01(num(norm.h, 0)),
      note: o.note ? String(o.note).slice(0, 200) : ''
    };
  }

  /** 复制并规范化一个区域（用于拖动/缩放后写回）。 */
  function updateRegion(region, patch) {
    if (!region) return null;
    var next = {
      id: region.id,
      qid: patch && patch.qid !== undefined ? String(patch.qid).trim() : region.qid,
      page: patch && patch.page !== undefined ? Math.max(1, Math.round(num(patch.page, region.page))) : region.page,
      x: clamp01(num(patch && patch.x !== undefined ? patch.x : region.x, 0)),
      y: clamp01(num(patch && patch.y !== undefined ? patch.y : region.y, 0)),
      w: clamp01(num(patch && patch.w !== undefined ? patch.w : region.w, 0)),
      h: clamp01(num(patch && patch.h !== undefined ? patch.h : region.h, 0)),
      note: patch && patch.note !== undefined ? String(patch.note).slice(0, 200) : (region.note || '')
    };
    return next;
  }

  /**
   * 给同一题号的多个块编号：part 1..n、partCount = n。
   * 编号顺序 = 标注顺序（教师拖出来的先后），这正是跨栏答案的阅读顺序。
   */
  function assignParts(regions) {
    var list = Array.isArray(regions) ? regions : [];
    var groups = new Map();
    var order = [];
    list.forEach(function (r) {
      if (isIdentityRegion(r)) {
        // 身份区不编号，也不参与答案拼接
        if (r.part !== undefined) delete r.part;
        if (r.partCount !== undefined) delete r.partCount;
        return;
      }
      var key = String(r.qid || '').trim();
      if (!groups.has(key)) { groups.set(key, []); order.push(key); }
      groups.get(key).push(r);
    });
    order.forEach(function (key) {
      var arr = groups.get(key);
      arr.forEach(function (r, i) {
        r.part = i + 1;
        r.partCount = arr.length;
      });
    });
    return list;
  }

  /** 按题号分组（保持首次出现顺序）。 */
  function groupByQid(regions) {
    var list = Array.isArray(regions) ? regions : [];
    var map = new Map();
    var order = [];
    list.forEach(function (r) {
      var key = String(r.qid || '').trim();
      if (!map.has(key)) { map.set(key, []); order.push(key); }
      map.get(key).push(r);
    });
    return order.map(function (k) { return { qid: k, regions: map.get(k) }; });
  }

  /**
   * 找出题清单里**没有**被标注区域的题号。
   * 用于明确提示老师"还有 N 道题没圈"。
   */
  function missingQids(questions, regions) {
    var annotated = new Set(questionRegions(regions).map(function (r) { return String(r.qid || '').trim(); }));
    var out = [];
    (questions || []).forEach(function (q) {
      var id = String((q && q.id !== undefined ? q.id : q) || '').trim();
      if (!id) return;
      if (!annotated.has(id)) out.push(id);
    });
    return out;
  }

  /** 题清单里已被标注的题号。 */
  function annotatedQids(questions, regions) {
    var annotated = new Set(questionRegions(regions).map(function (r) { return String(r.qid || '').trim(); }));
    var out = [];
    (questions || []).forEach(function (q) {
      var id = String((q && q.id !== undefined ? q.id : q) || '').trim();
      if (id && annotated.has(id)) out.push(id);
    });
    return out;
  }

  /* ------------------------- 微调 ------------------------- */

  /**
   * 整体平移 / 缩放一批区域（用于套用模板后与实际图片对齐）。
   * @param {Array} regions
   * @param {Object} opt {dx, dy, scale, anchorX, anchorY}  dx/dy 为归一化位移
   */
  function transformRegions(regions, opt) {
    opt = opt || {};
    var dx = num(opt.dx, 0);
    var dy = num(opt.dy, 0);
    var scale = num(opt.scale, 1) || 1;
    var ax = num(opt.anchorX, 0.5);
    var ay = num(opt.anchorY, 0.5);
    return (regions || []).map(function (r) {
      var x = num(r.x), y = num(r.y), w = num(r.w), h = num(r.h);
      if (scale !== 1) {
        var nx = ax + (x - ax) * scale;
        var ny = ay + (y - ay) * scale;
        var nw = w * scale;
        var nh = h * scale;
        x = nx; y = ny; w = nw; h = nh;
      }
      return updateRegion(r, {
        x: clamp01(x + dx),
        y: clamp01(y + dy),
        w: clamp01(w),
        h: clamp01(h)
      });
    });
  }

  /**
   * 把归一化矩形整体旋转 90 的整数倍（deg 取 90/-90/180）。
   * 用单位正方形角点变换推导，结果为精确值（无三角函数浮点误差），
   * 因此旋转后选区与像素严格对齐。
   * 顺时针 90°：(x,y)→(1-y, x)  ⇒ x'=1-(y+h), y'=x, w'=h, h'=w
   * 逆时针 90°：(x,y)→(y, 1-x)  ⇒ x'=y, y'=1-(x+w), w'=h, h'=w
   */
  function rotateRegions(regions, deg) {
    var d = ((num(deg, 0) % 360) + 360) % 360;
    if (!d) return (regions || []).slice();
    return (regions || []).map(function (r) {
      var x = clamp01(num(r.x));
      var y = clamp01(num(r.y));
      var w = clamp01(num(r.w));
      var h = clamp01(num(r.h));
      var nx, ny, nw, nh;
      if (d === 90) {
        nx = 1 - (y + h); ny = x; nw = h; nh = w;
      } else if (d === 270) {
        nx = y; ny = 1 - (x + w); nw = h; nh = w;
      } else if (d === 180) {
        nx = 1 - (x + w); ny = 1 - (y + h); nw = w; nh = h;
      } else {
        return updateRegion(r, { x: x, y: y, w: w, h: h });
      }
      return updateRegion(r, {
        x: clamp01(nx), y: clamp01(ny), w: clamp01(nw), h: clamp01(nh)
      });
    });
  }

  /* ------------------------- 模板 ------------------------- */

  /**
   * 由当前标注生成模板。
   * 模板只保存归一化坐标 + 缩略图，不含具体图片。
   */
  function makeTemplate(o) {
    o = o || {};
    var regions = (o.regions || []).map(function (r) {
      return {
        qid: String(r.qid || '').trim(),
        page: Math.max(1, Math.round(num(r.page, 1))),
        x: clamp01(num(r.x, 0)),
        y: clamp01(num(r.y, 0)),
        w: clamp01(num(r.w, 0)),
        h: clamp01(num(r.h, 0))
      };
    });
    return {
      id: o.id || makeId('T'),
      name: String(o.name || '未命名模板').slice(0, 60),
      createdAt: o.createdAt || new Date().toISOString(),
      thumb: o.thumb || '',
      regions: regions
    };
  }

  /** 从模板恢复区域对象（保留 id 以便继续编辑）。 */
  function regionsFromTemplate(template, idPrefix) {
    return (template && template.regions ? template.regions : []).map(function (r, i) {
      return {
        id: (idPrefix || 'R') + '_t' + i + '_' + Math.random().toString(36).slice(2, 6),
        qid: r.qid,
        page: r.page,
        x: r.x, y: r.y, w: r.w, h: r.h,
        note: ''
      };
    });
  }

  /** 取模板中属于某一页的区域。 */
  function templatePageRegions(template, page) {
    var p = Math.max(1, Math.round(num(page, 1)));
    return (template && template.regions ? template.regions : []).filter(function (r) {
      return Math.round(num(r.page, 1)) === p;
    });
  }

  /**
   * 取模板中「目标答题卡实际拥有」的页的区域。
   * 少页卡套用多页模板时，超出页数的标注必须忽略，
   * 否则会被错误地裁到第一页图片上。
   */
  function templateRegionsForPages(template, pageCount) {
    var total = Math.max(1, Math.round(num(pageCount, 1)));
    return regionsFromTemplate(template).filter(function (r) {
      var p = Math.round(num(r.page, 1));
      return p >= 1 && p <= total;
    });
  }

  /* ------------------------- 裁剪（浏览器侧） ------------------------- */

  /**
   * 按归一化坐标从源画布裁出区域图。
   * 源画布应当是**原始分辨率**（或尽可能高的），这样裁出来的小块才清晰。
   *
   * @param {HTMLCanvasElement} source
   * @param {Object} norm {x,y,w,h} 归一化矩形
   * @param {Object} opt {maxDim, quality, pad}
   * @returns {Object} {dataUrl, width, height} 失败返回 null
   */
  function cropFromCanvas(source, norm, opt) {
    if (!source || !source.getContext) return null;
    opt = opt || {};
    var sw = source.width;
    var sh = source.height;
    if (!sw || !sh) return null;

    var padded = padNorm(norm, num(opt.pad, 6), sw, sh);
    var rect = normToRect(padded, sw, sh);
    var x = Math.max(0, Math.floor(rect.x));
    var y = Math.max(0, Math.floor(rect.y));
    var w = Math.max(1, Math.min(sw - x, Math.ceil(rect.w)));
    var h = Math.max(1, Math.min(sh - y, Math.ceil(rect.h)));
    if (x + w > sw) w = sw - x;
    if (y + h > sh) h = sh - y;
    if (w <= 0 || h <= 0) return null;

    var maxDim = Math.max(200, num(opt.maxDim, 1600));
    var scale = Math.min(1, maxDim / Math.max(w, h));
    var ow = Math.max(1, Math.round(w * scale));
    var oh = Math.max(1, Math.round(h * scale));

    var canvas = document.createElement('canvas');
    canvas.width = ow;
    canvas.height = oh;
    var ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, x, y, w, h, 0, 0, ow, oh);

    var quality = Math.min(1, Math.max(0.4, num(opt.quality, 0.92)));
    var dataUrl = '';
    try { dataUrl = canvas.toDataURL('image/jpeg', quality); }
    catch (e) { return null; }
    return { dataUrl: dataUrl, width: ow, height: oh };
  }

  /**
   * 把一批区域按题号 + 顺序整理成提交给后端的 regions 数组。
   * @param {Array} crops [{region, dataUrl}]
   */
  function buildRegionPayload(crops) {
    var list = (crops || []).filter(function (c) {
      return c && c.dataUrl && c.region && !isIdentityRegion(c.region);
    });
    // 先按题号分组、组内按 part 排序，再统一编 part/partCount
    var groups = new Map();
    var order = [];
    list.forEach(function (c) {
      var key = String(c.region.qid || '').trim();
      if (!groups.has(key)) { groups.set(key, []); order.push(key); }
      groups.get(key).push(c);
    });
    var out = [];
    order.forEach(function (key) {
      var arr = groups.get(key).slice().sort(function (a, b) {
        return (num(a.region.part, 0) - num(b.region.part, 0));
      });
      arr.forEach(function (c, i) {
        out.push({
          qid: key,
          part: i + 1,
          partCount: arr.length,
          page: num(c.region.page, 1),
          ...(c.warnings?.length ? {warnings:c.warnings} : {}),
          ...(c.blank ? { blank: true } : {}),
          ...(c.rereadDataUrl ? { rereadDataUrl: c.rereadDataUrl } : {}),
          dataUrl: c.dataUrl
        });
      });
    });
    return out;
  }

  return {
    MIN_SIZE: MIN_SIZE,
    IDENTITY_QID: IDENTITY_QID,
    isIdentityRegion: isIdentityRegion,
    identityRegions: identityRegions,
    questionRegions: questionRegions,
    pickIdentityRegion: pickIdentityRegion,
    clamp01: clamp01,
    makeId: makeId,
    rectToNorm: rectToNorm,
    normToRect: normToRect,
    padNorm: padNorm,
    areaOf: areaOf,
    overlapRatio: overlapRatio,
    createRegion: createRegion,
    updateRegion: updateRegion,
    assignParts: assignParts,
    groupByQid: groupByQid,
    missingQids: missingQids,
    annotatedQids: annotatedQids,
    transformRegions: transformRegions,
    rotateRegions: rotateRegions,
    makeTemplate: makeTemplate,
    regionsFromTemplate: regionsFromTemplate,
    templatePageRegions: templatePageRegions,
    templateRegionsForPages: templateRegionsForPages,
    cropFromCanvas: cropFromCanvas,
    buildRegionPayload: buildRegionPayload
  };
});
