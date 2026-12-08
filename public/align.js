/* ============================================================
 * 文砚判 · 自动对齐前端封装
 *
 * 机读卡批改前，把学生卡与「空白模板卡」对齐：
 *   四角黑方块检测 → 透视矫正 → OpenCV ECC 精对齐 → 相关系数判定。
 *
 * 设计约束（与现有约定一致）：
 *   - 只提示、不拦分：对齐质量差只标记「需复核」，分数照常计入。
 *   - 失败降级：任何异常都用原图继续判分，绝不中断阅卷。
 *   - 图片不出域：模板与学生卡只发给本机 server（由本地 sidecar 处理）。
 * ============================================================ */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AlignClient = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function num(v, dflt) {
    var n = Number(v);
    return Number.isFinite(n) ? n : dflt;
  }

  async function request(url, options) {
    var res = await fetch(url, options || {});
    var data;
    try { data = await res.json(); }
    catch (e) { throw new Error('对齐服务返回格式异常（HTTP ' + res.status + '）'); }
    if (!res.ok && !data) throw new Error('对齐服务请求失败（HTTP ' + res.status + '）');
    return data;
  }

  /** 引擎 + 模板状态。 */
  async function getStatus() {
    try { return await request('/api/align-status'); }
    catch (e) { return { ok: false, available: false, templateReady: false, reason: e.message }; }
  }

  /** 上传空白模板卡（dataUrl）。 */
  async function saveTemplate(dataUrl) {
    if (!/^data:image\//.test(String(dataUrl || ''))) {
      return { ok: false, reason: '请选择一张图片文件' };
    }
    try { return await request('/api/align/template', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: dataUrl })
    }); }
    catch (e) { return { ok: false, reason: e.message }; }
  }

  async function deleteTemplate() {
    try { return await request('/api/align/template', { method: 'DELETE' }); }
    catch (e) { return { ok: false, reason: e.message }; }
  }

  /**
   * 批量对齐。
   * @param {Array<string>} dataUrls 学生卡 dataUrl
   * @param {Object} options {minCorrelation, maxSide, motion}
   * @returns {Promise<{ok:boolean, items:Array<{image,status,correlation,reason}>, error:string}>}
   *   失败时每项仍带 image（原图），status='fallback'。
   */
  async function align(dataUrls, options) {
    const list = Array.isArray(dataUrls) ? dataUrls.filter((x) => typeof x === 'string' && x) : [];
    if (!list.length) return { ok: false, items: [], error: '没有可对齐的图片' };
    try {
      const out = await request('/api/align', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ images: list, options: options || {} })
      });
      const items = Array.isArray(out.items) ? out.items : [];
      // 兜底：服务端若漏项，用原图补齐，保证调用方按下标取never undefined
      while (items.length < list.length) {
        items.push({ image: list[items.length], status: 'fallback', correlation: 0, reason: '对齐服务未返回该项' });
      }
      return { ok: !!out.ok, items: items.slice(0, list.length), error: out.error || '' };
    } catch (e) {
      return {
        ok: false,
        items: list.map((u) => ({ image: u, status: 'fallback', correlation: 0, reason: e.message })),
        error: e.message
      };
    }
  }

  /** dataUrl → HTMLCanvasElement（供现有 OMR 管线直接消费）。 */
  function dataUrlToCanvas(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = function () {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        if (!canvas.width || !canvas.height) return reject(new Error('对齐图尺寸为 0'));
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas);
      };
      img.onerror = function () { reject(new Error('对齐图解码失败')); };
      img.src = dataUrl;
    });
  }

  /** canvas → dataUrl（jpeg）。 */
  function canvasToDataUrl(canvas, quality) {
    return canvas.toDataURL('image/jpeg', num(quality, 0.9));
  }

  return {
    getStatus,
    saveTemplate,
    deleteTemplate,
    align,
    dataUrlToCanvas,
    canvasToDataUrl
  };
});
