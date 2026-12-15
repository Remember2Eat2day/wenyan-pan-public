/* Local diagnostics and OMR for teacher-selected rectangles. Never creates boxes. */
(function (root) {
  'use strict';
  const inWorker = typeof importScripts === 'function' && typeof document === 'undefined';
  if (inWorker) importScripts('omr.js');
  const omr = () => root.OmrCore || require('./omr.js');
  const cache = new WeakMap();
  const pending = new Map();
  let worker, seq = 0, disabled = false;

  function bounds(box, width, height) {
    if (!box || ![box.x,box.y,box.w,box.h].every(Number.isFinite) ||
        box.w <= 0 || box.h <= 0 || box.x < 0 || box.y < 0 ||
        box.x + box.w > 1.000001 || box.y + box.h > 1.000001 || !width || !height)
      throw new Error('请先在页内框选有效区域');
    return {
      left: Math.floor(box.x * width + 1e-8), top: Math.floor(box.y * height + 1e-8),
      right: Math.min(width, Math.ceil((box.x + box.w) * width - 1e-8)),
      bottom: Math.min(height, Math.ceil((box.y + box.h) * height - 1e-8))
    };
  }

  // Never move or shrink the teacher's box. Stop padding at adjacent boxes,
  // including diagonal neighbors and the identity area.
  // 2.6.x：横向余量单独放宽（旁批条带），纵向维持原值——小图页不因此整页读取。
  function limits(box, neighbors, width, height, padX, padY) {
    const b = { left: Math.max(0,box.left-padX), top: Math.max(0,box.top-padY),
      right: Math.min(width,box.right+padX), bottom: Math.min(height,box.bottom+padY) };
    for (const n of neighbors) {
      if (n.left >= b.right || n.right <= b.left || n.top >= b.bottom || n.bottom <= b.top) continue;
      if (n.left < box.right && n.right > box.left && n.top < box.bottom && n.bottom > box.top)
        return {...box, overlap:true};
      if (n.left >= box.right) b.right = n.left;
      if (n.right <= box.left) b.left = n.right;
      if (n.top >= box.bottom) b.bottom = n.top;
      if (n.bottom <= box.top) b.top = n.bottom;
    }
    return b;
  }

  function analyze({box, area, data, adaptive}) {
    const w = area.right-area.left, h = area.bottom-area.top;
    const left = box.left-area.left, top = box.top-area.top;
    const right = box.right-area.left, bottom = box.bottom-area.top;
    const count = (right-left)*(bottom-top);
    const hist = new Uint32Array(256);
    const gray = new Uint8Array(w*h);
    for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
      const i = y*w+x, j = 4*i;
      const v = gray[i] = data[j+3] ? (77*data[j]+150*data[j+1]+29*data[j+2]) >> 8 : 255;
      if (x>=left && x<right && y>=top && y<bottom) hist[v]++;
    }
    let bg = 255, total = hist[255];
    while (bg>0 && total<count*.15) total += hist[--bg];
    const rows = new Uint32Array(h), cols = new Uint32Array(w);
    let ink = 0, faint = 0;
    for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
      const diff = bg-gray[y*w+x];
      const insideX = x>=left && x<right, insideY = y>=top && y<bottom;
      if (diff<35) {
        if (insideX && insideY && diff>=15) faint++;
        continue;
      }
      if (insideY) cols[x]++;
      if (insideX) rows[y]++;
      if (insideX && insideY) ink++;
    }

    // Follow contiguous ink across the boundary until a gap of 3 pixels.
    let edge = false, adjusted = false;
    function reach(profile, start, dir, room, base) {
      let last = -Infinity;
      for (let i=-2; i<=0; i++) if (profile[start+i*dir]) last = i;
      if (last !== -Infinity) {
        edge = true;
        if (adaptive) for (let i=1; i<=room && i-last<=3; i++)
          if (profile[start+i*dir]) last = i;
      }
      const pad = Math.min(room,Math.max(base,8,last+3));
      if (pad>8) adjusted = true;
      return pad;
    }
    // 2.6.x 旁批条带：左右各无条件带上一点空白——学生补写的字常写在页边且未必画
    // 插入号，只按墨迹连续性扩边够不着。邻框挡路时 room 自然收窄，不会吞掉隔壁题区；
    // 上下不加（行间小字本来就落在框内）。
    const gutter = Math.min(64, Math.max(12, Math.round(w * 0.03)));
    const rect = {
      left: box.left-reach(cols,left,-1,left,gutter), right: box.right+reach(cols,right-1,1,w-right,gutter),
      top: box.top-reach(rows,top,-1,top,0), bottom: box.bottom+reach(rows,bottom-1,1,h-bottom,0)
    };
    const inkRatio = ink/count;
    const lowQuality = bg<120 || inkRatio>.55 || Math.min(bottom-top,right-left)<24 ||
      (inkRatio<.001 && faint/count>.005);
    const blank = !lowQuality && ink<Math.max(3, count*.0001);
    const warnings = [];
    // 2.5.x 彻底移除两类提示：画框重叠是老师合理的圈选布局（停止扩边的保护行为保留，
    // 但不再提示）；笔画触边由扩边逻辑自动处理。空白与低质量是真信号，保留。
    if (blank) warnings.push('疑似空白，请核对原图');
    if (lowQuality) warnings.push('图像偏暗、对比度不足或尺寸过小，请核对');
    return {rect, blank, edge, lowQuality, warnings, inkRatio, adjusted};
  }

  // Give the OMR core the same absolute coordinates as the source canvas,
  // while sending only pixels inside the manually selected grid to the worker.
  function run(job) {
    if (job.kind !== 'omr') return analyze(job);
    const {area, data, width, height, args} = job;
    const stride = area.right-area.left;
    function getImageData(x,y,w,h) {
      if (x<area.left || y<area.top || x+w>area.right || y+h>area.bottom) throw Error('选项超出填涂区');
      const out = new Uint8ClampedArray(w*h*4);
      for (let r=0; r<h; r++) {
        const i = ((y+r-area.top)*stride+x-area.left)*4;
        out.set(data.subarray(i,i+w*4),r*w*4);
      }
      return {data:out};
    }
    return omr().detectFromCanvas({width,height,getContext:()=>({getImageData})}, ...args);
  }

  if (inWorker) {
    root.onmessage = ({data:{id,job}}) => root.postMessage({id,result:run(job)});
    return;
  }

  function stop() {
    disabled = true;
    if (worker) worker.terminate();
    for (const done of pending.values()) done(null);
    pending.clear();
  }

  async function dispatch(canvas, job) {
    const a = job.area;
    const read = () => canvas.getContext('2d').getImageData(a.left,a.top,a.right-a.left,a.bottom-a.top).data;
    if (!disabled && typeof Worker !== 'undefined') {
      try {
        if (!worker) {
          worker = new Worker('vision.js');
          worker.onerror = worker.onmessageerror = stop;
          worker.onmessage = ({data:{id,result}}) => pending.get(id)?.(result);
        }
        const data = read();
        const value = await new Promise((resolve) => {
          const id = ++seq;
          const timer = setTimeout(stop,15000);
          pending.set(id, result => { clearTimeout(timer); pending.delete(id); resolve(result); });
          worker.postMessage({id,job:{...job,data}},[data.buffer]);
        });
        if (value) return value;
      } catch (_) { stop(); }
    }
    if (job.kind === 'omr') return omr().detectFromCanvas(canvas,...job.args);
    return analyze({...job,data:read()});
  }

  async function inspect(canvas, region, {adaptive=true,neighbors=[]}={}) {
    const {width,height} = canvas;
    const box = bounds(region,width,height);
    const others = neighbors.filter(n => n !== region && (!region.id || region.id !== n.id) &&
      Number(n.page||1)===Number(region.page||1))
      .map(n => bounds(n,width,height));
    // 2.6.x：横向 64px 容纳左右旁批条带（limits 会按邻框收窄），纵向保持 32/8
    const area = limits(box,others,width,height,adaptive?64:8,adaptive?32:8);
    const key = JSON.stringify([width,height,box,area,adaptive]);
    // Source canvases are immutable per decoded page. Cache only measurements.
    if (!cache.has(canvas)) cache.set(canvas,new Map());
    const page = cache.get(canvas);
    if (!page.has(key)) {
      if (page.size>=128) page.delete(page.keys().next().value);
      page.set(key,dispatch(canvas,{box,area,adaptive}).catch(e => {page.delete(key);throw e;}));
    }
    const {rect,warnings,...metrics} = await page.get(key);
    return {...metrics,warnings:warnings.slice(),region:{...region,
      x:rect.left/width,y:rect.top/height,w:(rect.right-rect.left)/width,h:(rect.bottom-rect.top)/height}};
  }

  async function detectOmr(canvas, count, options, grid, opt) {
    const {width,height} = canvas;
    const area = bounds(grid,width,height);
    return dispatch(canvas,{kind:'omr',area,width,height,args:[count,options,grid,opt]});
  }
  const api = {inspect,detectOmr,invalidate:canvas=>cache.delete(canvas)};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WenyanVision = api;
})(typeof self !== 'undefined' ? self : globalThis);
