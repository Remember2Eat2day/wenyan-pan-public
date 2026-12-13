'use strict';
/**
 * 前端任务归档辅助（纯函数 + File 读取），不直接访问文件系统。
 * 文件读写由桌面版 window.WenyanArchive 提供；浏览器模式下自动降级为不归档。
 */
(function () {
  const clone = (v) => {
    if (v === undefined || v === null) return null;
    try { return JSON.parse(JSON.stringify(v)); } catch (_) { return null; }
  };

  function sanitizeExamName(raw) {
    let s = String(raw === undefined || raw === null ? '' : raw).trim();
    s = s.replace(/[\\/:*?"<>|\x00-\x1F]/g, '_').replace(/\.\./g, '_').replace(/_{2,}/g, '_');
    s = s.replace(/\s+/g, ' ').replace(/^[._\s]+|[._\s]+$/g, '');
    if (s.length > 80) s = s.slice(0, 80);
    return s || '未命名考试';
  }

  function makeTaskId() {
    return 'T' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function extOf(name, fallback) {
    const m = String(name || '').match(/\.[a-z0-9]{1,8}$/i);
    return m ? m[0] : (fallback || '.png');
  }

  function archiveNameFor(file) {
    const id = String((file && file.id) || 'file').replace(/[^A-Za-z0-9_-]/g, '_');
    const sourceName = file && file.sourceFile && file.sourceFile.name;
    return id + extOf(sourceName, file && file.name, '.png');
  }

  function pdfArchiveNameFor(file) {
    // 同一份 PDF 的所有页共用一个唯一 docId，归档文件名也必须统一；
    // 旧逻辑用页 id 命名会让非首页出现磁盘上并不存在的「幻影文件名」。
    const docKey = file && file._pdfRef && file._pdfRef.docKey;
    const id = String(docKey || (file && file.id) || 'file').replace(/[^A-Za-z0-9_-]/g, '_');
    const sourceName = file && file.pdfSourceName;
    return '_source_' + id + extOf(sourceName, '.pdf');
  }

  /** 生成任务快照。只存可序列化字段，不存 File / dataUrl / thumb。 */
  function buildManifest(state, meta) {
    // 原图归属索引：磁盘只存字节，恢复时靠这张表把原图还回对应答题卡。
    // 文件名本身就是 id+ext，索引同时兼容安全文件名改写与 PDF 源文件的 _source_ 前缀。
    const originalIndex = [];
    const indexedPdf = new Set(); // 同一 PDF 原文件只在索引里出现一次（按 docKey 去重）
    (Array.isArray(state.files) ? state.files : []).forEach((f) => {
      const ownerId = String((f && f.id) || '');
      if (!ownerId) return;
      // 只索引真正会落盘的原图。恢复后的未物化 PDF 页也带 archiveName，
      // 但磁盘上并没有对应 JPG，写进索引只是幻影记录。
      if (f.sourceFile) {
        originalIndex.push({ name: f.archiveName || archiveNameFor(f), ownerId, role: 'file' });
      }
      // PDF 原文件：含未物化页（有 _pdfRef）也要建索引，恢复时把 PDF 还回给这些页。
      // 但同一份 PDF 只索引一次（首页或首个持有 _pdfRef 的页），避免 originals 目录里重复。
      const docKey = f._pdfRef ? f._pdfRef.docKey : null;
      const hasPdf = f.pdfSourceName || f.pdfOriginalFile || docKey;
      if (hasPdf && !indexedPdf.has(docKey || ownerId)) {
        indexedPdf.add(docKey || ownerId);
        originalIndex.push({
          name: f.pdfSourceArchiveName || pdfArchiveNameFor(f),
          ownerId,
          role: 'pdf'
        });
      }
    });
    const files = (Array.isArray(state.files) ? state.files : []).map((f) => ({
      id: f.id, sheetId:f.sheetId || f.id, sha256:f.sha256 || "",
      revisions:clone(f.revisions || []), lastFailure:f.lastFailure || "",
      name: f.name,
      size: Number(f.size) || 0,
      status: f.status,
      error: clone(f.error),
      logs: clone(f.logs) || [],
      continuation: !!f.continuation,
      columnCount: Number(f.columnCount) || 1,
      columnConfidence: Number(f.columnConfidence) || 0,
      columnReason: String(f.columnReason || ''),
      // 分栏图是 base64 dataURL，写进 manifest 会让清单膨胀几十 MB；
      // 恢复任务时一律用原图重新 processImage 重建，无需持久化图片本身。
      columnImageCount: Array.isArray(f.columnImages) ? f.columnImages.length : 0,
      width: Number(f.width) || 0,
      height: Number(f.height) || 0,
      rotation: ((Number(f.rotation) || 0) % 360 + 360) % 360,
      pdfPage: Number(f.pdfPage) || 0,
      pdfSourceName: String(f.pdfSourceName || ''),
      archiveName: f.archiveName || archiveNameFor(f),
      // 所有页统一指向同一份共享 PDF，不保留每页自己的旧名字。
      pdfSourceArchiveName: f.pdfSourceName ? pdfArchiveNameFor(f) : '',
      // PDF 页始终保留「文档 key + 页号 + 基名」：阅卷批次完成后可释放
      // 未编辑的 JPEG，成绩仍留在 result 中，之后从共享 PDF 按需恢复。
      _pdfRef: (f._pdfRef && !f._pdfSourceDirty) ? {
        docKey: String(f._pdfRef.docKey || ''),
        pageNo: Number(f._pdfRef.pageNo) || 0,
        baseName: String(f._pdfRef.baseName || '')
      } : null,
      result: clone(f.result),
      omrResult: clone(f.omrResult)
    }));
    return {
      id: String(meta.id),
      examName: sanitizeExamName(meta.examName),
      createdAt: Number(meta.createdAt) || Date.now(),
      updatedAt: Number(meta.updatedAt) || Date.now(),
      imagesCleaned: !!meta.imagesCleaned,
      cleanedAt: Number(meta.cleanedAt) || 0,
      activeFileId: state.activeFileId || (files[0] && files[0].id) || null,
      // 接入溯源（1.3.0）：这份成绩当时用的是哪套接口。只记存档名 / 模型名 / 地址，
      // Key 一律不入档——归档目录会被任务包导出带走，不能夹带凭据。
      access: (() => {
        const c = state.channel || {};
        const list = Array.isArray(state.channelProfiles) ? state.channelProfiles : [];
        const cur = list.filter((p) => p && p.id === state.channelProfileId)[0];
        return {
          profile: String((cur && cur.name) || ''),
          model: String(c.model || ''),
          baseUrl: String(c.baseUrl || '')
        };
      })(),
      files,
      originalIndex,
      // 按题指定接入（1.3.1）：本轮开跑时固化的规则留痕，只有题号与存档名。
      // 仅供归档内部追溯判分口径，界面不显示、成绩单与分析导出不含，也不写 Key。
      questionChannelRun: Array.isArray(state.questionChannelRun)
        ? state.questionChannelRun.map((r) => ({ qid: String((r && r.qid) || ''), name: String((r && r.name) || '') }))
        : [],
      // 阅卷续跑进度（1.1.0）：暂停/重启后据此继续，不从第一份重来。
      runResume: (state.runResume && typeof state.runResume === 'object') ? clone(state.runResume) : null,
      snapshot: {
        grading: clone(state.grading),
        reference: clone(state.reference),
        image: clone(state.image),
        columnMode: 'region',
        pdfPageMode: state.pdfPageMode || 'separate',
        pdfPagesPerSheet: Math.max(2, Math.min(999, Math.floor(Number(state.pdfPagesPerSheet) || 2))),
        omr: clone(state.omr),
        annotate: {
          byGroup: clone(state.annotate && state.annotate.byGroup) || {},
          activeQid: String((state.annotate && state.annotate.activeQid) || ''),
          templateId: String((state.annotate && state.annotate.templateId) || ''),
          // 套用到全部时锁定的模板快照：按任务归档，切换当前模板不会改变已绑定任务的裁图口径。
          templateBinding: clone(state.annotate && state.annotate.templateBinding) || null
        },
        templates: clone(state.templates) || [],
        corrections: clone(state.corrections) || {},
        // 待应用草稿是任务私有数据（1.1.4）：随任务归档，切换任务不串味。
        // 长期记忆 memory 是全局偏好，仍留在 localStorage，不进任务快照。
        assistantDrafts: (state.assistant && Array.isArray(state.assistant.drafts))
          ? clone(state.assistant.drafts) : []
      }
    };
  }

  async function readBytes(file) {
    if (!file) return null;
    if (typeof file.arrayBuffer === 'function') return await file.arrayBuffer();
    // 兼容旧式 originals：主进程读取回来的是 ArrayBuffer，浏览器里没有 FileReader 可读它。
    if (typeof ArrayBuffer !== 'undefined' && file instanceof ArrayBuffer) return file;
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(file)) {
      return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
    }
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('读取原图失败'));
      reader.readAsArrayBuffer(file);
    });
  }

  /** 收集原图描述符，不读取 bytes；saveTaskBatched 逐批读取以限制内存峰值。
   *  懒渲染下未物化的 PDF 页只保存共享 PDF（一份），恢复后按 _pdfRef 渲染。
   *  同 PDF 的每页都持有 File 引用，取消导入从中间页开始也能完整归档。 */
  function collectOriginalDescriptors(files) {
    const out = [];
    const savedPdf = new Set(); // 同一份 PDF 原文件只存一次（按 docKey 去重）
    // 先建立「PDF 文档 key → 原始 PDF File」映射（首页持有 pdfOriginalFile）
    const pdfByDocKey = new Map();
    for (const f of (Array.isArray(files) ? files : [])) {
      if (f && f.pdfOriginalFile && f._pdfRef) pdfByDocKey.set(f._pdfRef.docKey, f.pdfOriginalFile);
    }
    for (const f of (Array.isArray(files) ? files : [])) {
      // 1) 已物化的页：保存其 JPEG 原图（保持逐页归属，恢复后不必重渲染）
      if (f && f.sourceFile) {
        out.push({
          ownerId: f.id,
          role: 'file',
          name: f.archiveName || archiveNameFor(f),
          file: f.sourceFile,
          size: f.sourceFile.size || 0
        });
      }
      // 2) PDF 原文件：按 docKey 去重保存（含未物化页的共享 PDF）
      const docKey = f && f._pdfRef ? f._pdfRef.docKey : null;
      const pdfFile = f && f.pdfOriginalFile ? f.pdfOriginalFile : (docKey ? pdfByDocKey.get(docKey) : null);
      if (pdfFile && docKey && !savedPdf.has(docKey)) {
        savedPdf.add(docKey);
        out.push({
          ownerId: f.id,
          role: 'pdf',
          name: f.pdfSourceArchiveName || pdfArchiveNameFor(f),
          file: pdfFile,
          size: pdfFile.size || 0
        });
      }
    }
    return out;
  }

  function mimeOf(name) {
    const ext = extOf(name, '').toLowerCase();
    if (ext === '.pdf') return 'application/pdf';
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.bmp') return 'image/bmp';
    return 'image/png';
  }

  function taskTime(ts) {
    const d = new Date(Number(ts) || Date.now());
    if (Number.isNaN(d.getTime())) return '未知时间';
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /**
   * 分批保存任务：把 originals 按字节阈值切成多批，分多次 IPC 调用主进程 saveTask，
   * 避免数百页原图一次性传输阻塞主进程。每批约 batchBytes 字节。
   * @param {Object} api window.WenyanArchive
   * @param {Object} args { examName, manifest, originals, batchBytes, onProgress }
   */
  async function saveTaskBatched(api, args) {
    const batchBytes = Math.max(4 * 1024 * 1024, Number(args.batchBytes) || 24 * 1024 * 1024);
    // 延迟读 File：若先 collectOriginals 把全部 bytes 放进数组，分次 IPC 也救不了峰值内存。
    // descriptors 只保留 File 引用；每批发送并等待落盘后才读取下一批。
    const descriptors = Array.isArray(args.descriptors) ? args.descriptors
      : (Array.isArray(args.originals) ? args.originals : []).map((o) => ({ ownerId: o.ownerId, role: o.role, name: o.name, file: o.bytes, size: o.bytes && o.bytes.byteLength }));
    const batches = [];
    let cur = [];
    let curBytes = 0;
    for (const d of descriptors) {
      const sz = Math.max(0, Number(d.size) || (d.file && d.file.size) || 0);
      if (cur.length && curBytes + sz > batchBytes) { batches.push(cur); cur = []; curBytes = 0; }
      cur.push(d); curBytes += sz;
    }
    // 有内容时必须提交最后一批；完全没有原图时也保留一个空批次，
    // 让主进程先创建 manifest。旧条件写反，导致所有非空任务 total=0、
    // 从未调用 saveTask，却被上层误认为首次保存成功。
    if (cur.length || !batches.length) batches.push(cur);
    const total = batches.length;
    let lastOut = null;
    for (let i = 0; i < batches.length; i++) {
      const originals = [];
      for (const d of batches[i]) {
        if (!d.file) continue;
        originals.push({ ownerId: d.ownerId, role: d.role, name: d.name, bytes: await readBytes(d.file) });
      }
      const out = await api.saveTask({
        examName: args.examName,
        manifest: args.manifest,
        originals,
        batchIndex: i,
        totalBatches: total
      });
      if (!out || !out.ok) throw new Error((out && out.message) || '写入任务档案失败（第 ' + (i + 1) + '/' + total + ' 批）');
      // 主进程的 done 表示「整个任务已归档完毕」，所以中途批次正常返回 false；
      // 早期 mock 不返回该字段也兼容，只有末批明确 false 才是失败。
      if (i === total - 1 && out.done === false) {
        throw new Error('归档批次未完成：第 ' + (i + 1) + '/' + total + ' 批');
      }
      lastOut = out;
      if (typeof args.onProgress === 'function') {
        try { args.onProgress(i + 1, total); } catch (_) { /* noop */ }
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return lastOut;
  }

  window.TaskArchive = {
    available: !!(window.WenyanArchive && window.WenyanArchive.available),
    sanitizeExamName,
    makeTaskId,
    buildManifest,
    collectOriginalDescriptors,
    saveTaskBatched,
    mimeOf,
    taskTime
  };
})();
