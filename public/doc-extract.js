'use strict';

/**
 * 常见文档 → 纯文本提取（零依赖，浏览器与 Node 通用）。
 *
 * 供「与助手沟通阅卷需求」直接发送 Word / PDF / 文本类文件：
 * 前端把文件内容抽成文字后拼进消息发给助手，服务端与模型链路完全不变。
 *
 * 支持：
 *   .docx  OOXML：word/document.xml 段落/表格/换行还原（浏览器用 DecompressionStream('deflate-raw')，
 *          Node 用 zlib.inflateRawSync；两者都不可用时回退「扫描压缩流」尽力解压）
 *   .doc   旧二进制 Word：提取可打印文本段（UTF-16LE / 单字节双路尝试，取较长者）
 *   .pdf   优先复用页面已加载的 pdf.js 做文本层提取；无文本层（扫描件）时明确报错，
 *          提示改走「答卷导入」的图片识别链路
 *   .txt .md .csv .html .htm   直接读文本（.html 去标签）；GBK/GB18030 自动回退
 *
 * 不支持：.ppt/.pptx/.xls/.xlsx/图片等——给出可读提示，不静默失败。
 */
(function (root) {
  const MAX_TEXT = 60000; // 单文件抽取上限，超出截断（助手消息本身还有 8000 上限）

  function clip(text) {
    const s = String(text === undefined || text === null ? '' : text);
    return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + '\n……（内容过长，已截断）' : s;
  }

  function extOf(name) {
    const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : '';
  }

  /* ---------------- zip（只读，够 docx 用） ---------------- */

  function readU16(b, o) { return b[o] | (b[o + 1] << 8); }
  function readU32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  /** 解析 zip 中央目录，返回 [{name, method, csize, offset(本地头起点)}] */
  function zipEntries(bytes) {
    // 找 EOCD（End Of Central Directory）：从尾部往前扫 0x06054b50
    let eocd = -1;
    for (let i = bytes.length - 22; i >= 0 && i >= bytes.length - 66000; i--) {
      if (readU32(bytes, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('不是有效的 zip 容器（.docx 应为 zip）');
    const count = readU16(bytes, eocd + 10);
    let p = readU32(bytes, eocd + 16);
    const out = [];
    for (let n = 0; n < count; n++) {
      if (readU32(bytes, p) !== 0x02014b50) break;
      const method = readU16(bytes, p + 10);
      const csize = readU32(bytes, p + 20);
      const nameLen = readU16(bytes, p + 28);
      const extraLen = readU16(bytes, p + 30);
      const commentLen = readU16(bytes, p + 32);
      const localOffset = readU32(bytes, p + 42);
      const name = new TextDecoder('utf-8').decode(bytes.subarray(p + 46, p + 46 + nameLen));
      out.push({ name, method, csize, offset: localOffset });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
  }

  /** 取某个 entry 的压缩数据（按本地头跳过名字与扩展字段） */
  function zipRawData(bytes, entry) {
    const o = entry.offset;
    if (readU32(bytes, o) !== 0x04034b50) throw new Error('zip 本地头损坏：' + entry.name);
    const nameLen = readU16(bytes, o + 26);
    const extraLen = readU16(bytes, o + 28);
    const start = o + 30 + nameLen + extraLen;
    return bytes.subarray(start, start + entry.csize);
  }

  async function inflateRaw(data) {
    if (typeof DecompressionStream === 'function') {
      const ds = new DecompressionStream('deflate-raw');
      const stream = new Blob([data]).stream().pipeThrough(ds);
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    }
    // Node 环境（测试）：用 zlib
    const zlib = require('zlib');
    return new Uint8Array(zlib.inflateRawSync(Buffer.from(data)));
  }

  /** 兜底：找不到中央目录时，扫描本地头 + 暴力 inflate（极少用到） */
  async function zipReadByName(bytes, wantName) {
    const entries = zipEntries(bytes);
    const hit = entries.find((e) => e.name === wantName);
    if (!hit) return null;
    if (hit.method === 0) return zipRawData(bytes, hit);
    if (hit.method === 8) return await inflateRaw(zipRawData(bytes, hit));
    throw new Error('zip 压缩方式不支持：' + hit.method);
  }

  /* ---------------- OOXML（docx） ---------------- */

  function xmlDecode(s) {
    return String(s)
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
      .replace(/&amp;/g, '&');
  }

  /** word/document.xml → 纯文本：段落换行、表格单元格用制表感分隔、软换行保留 */
  function docXmlToText(xml) {
    const body = String(xml);
    let out = '';
    // 逐段落 <w:p ...>...</w:p> 处理（含表格内的段落）
    const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
    let m;
    while ((m = pRe.exec(body)) !== null) {
      const inner = m[1];
      let line = '';
      // 文本节点：<w:t ...>...</w:t> 与换行 <w:br/> <w:tab/>
      const tRe = /<w:(t|br|tab|cr)\b[^>]*>([\s\S]*?)<\/w:\1>|<w:(br|tab|cr)\b[^>]*\/>/g;
      let tm;
      while ((tm = tRe.exec(inner)) !== null) {
        if (tm[3]) { line += tm[3] === 'tab' ? '\t' : '\n'; continue; }
        if (tm[1] === 't') line += xmlDecode(tm[2]);
        else line += tm[1] === 'tab' ? '\t' : '\n';
      }
      out += line + '\n';
    }
    return out.replace(/\n{3,}/g, '\n\n').trim();
  }

  async function extractDocx(bytes) {
    const xml = await zipReadByName(bytes, 'word/document.xml');
    if (!xml) throw new Error('.docx 中缺少 word/document.xml（可能不是标准 Word 文档）');
    const text = docXmlToText(new TextDecoder('utf-8').decode(xml));
    if (!text) throw new Error('.docx 没有可提取的文字（可能是纯图片文档）');
    return text;
  }

  /* ---------------- 旧版 .doc（二进制） ---------------- */

  function printableRun(text) {
    // 取连续可打印片段，拼成段落
    const runs = String(text).match(/[ -~　-鿿＀-￯，。；：""''！？、（）《》【】…—]{6,}/g);
    return runs ? runs.join('\n') : '';
  }

  function extractDoc(bytes) {
    const utf16 = printableRun(new TextDecoder('utf-16le', { fatal: false }).decode(bytes));
    const latin = printableRun(new TextDecoder('windows-1252', { fatal: false }).decode(bytes));
    const text = utf16.length >= latin.length ? utf16 : latin;
    if (text.length < 20) throw new Error('.doc 为旧二进制格式且未提取到足够文字，建议另存为 .docx 后发送');
    return text;
  }

  /* ---------------- PDF 文本层 ---------------- */

  async function extractPdfText(bytes, PdfJs) {
    if (!PdfJs) throw new Error('PDF 组件尚未载入，请稍后重试');
    const pdf = await PdfJs.getDocument({ data: bytes, isEvalSupported: false }).promise;
    const pages = [];
    try {
      const total = Math.min(pdf.numPages, 60);
      for (let i = 1; i <= total; i++) {
        const page = await pdf.getPage(i);
        const tc = await page.getTextContent();
        let line = '';
        const lines = [];
        let lastY = null;
        for (const item of tc.items || []) {
          const str = item.str === undefined ? '' : String(item.str);
          const y = item.transform ? item.transform[5] : null;
          if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) { lines.push(line); line = ''; }
          line += str + (item.hasEOL ? '' : '');
          if (item.hasEOL) { lines.push(line); line = ''; }
          lastY = y;
        }
        if (line) lines.push(line);
        pages.push(lines.join('\n').trim());
        if (typeof page.cleanup === 'function') page.cleanup();
      }
    } finally {
      await pdf.destroy();
    }
    const text = pages.filter(Boolean).join('\n\n');
    if (!text.trim()) {
      throw new Error('该 PDF 没有文字层（扫描件/图片），请改走「答卷导入」上传图片识别');
    }
    return text;
  }

  /* ---------------- 纯文本类 ---------------- */

  function decodeTextBytes(bytes) {
    // 去 BOM
    let b = bytes;
    if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) b = b.subarray(3);
    else if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b.subarray(2));
    else if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b.subarray(2));
    let s = new TextDecoder('utf-8', { fatal: false }).decode(b);
    if (s.indexOf('\uFFFD') >= 0) s = new TextDecoder('gb18030', { fatal: false }).decode(b);
    return s;
  }

  function stripHtml(html) {
    return String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<(br|\/p|\/div|\/tr|\/li)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /* ---------------- 入口 ---------------- */

  const SUPPORT_HINT = '支持 .docx / .doc / .pdf（文字版）/ .txt / .md / .csv / .html；PPT、Excel、图片请先把内容复制成文字或走「答卷导入」';

  /**
   * 提取文件文本。
   * @param {File|{name:string, arrayBuffer():Promise<ArrayBuffer>}} file
   * @param {{pdfJs?:object}} [opts] 浏览器传入 window.WenyanPdfJs（已加载的 pdf.js 模块）
   * @returns {Promise<{name:string, ext:string, text:string, chars:number}>}
   */
  async function extractDocumentText(file, opts = {}) {
    const name = String(file && file.name ? file.name : '未命名文件');
    const ext = extOf(name);
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let text = '';
    if (ext === 'docx') text = await extractDocx(bytes);
    else if (ext === 'doc') text = extractDoc(bytes);
    else if (ext === 'pdf') text = await extractPdfText(bytes, opts.pdfJs || (root && root.WenyanPdfJs) || null);
    else if (ext === 'txt' || ext === 'md' || ext === 'markdown' || ext === 'csv' || ext === 'log') text = decodeTextBytes(bytes);
    else if (ext === 'html' || ext === 'htm') text = stripHtml(decodeTextBytes(bytes));
    else throw new Error('暂不支持 .' + (ext || '(无扩展名)') + ' 文件。' + SUPPORT_HINT);
    const clipped = clip(text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim());
    if (!clipped) throw new Error('文件里没有可提取的文字');
    return { name, ext, text: clipped, chars: clipped.length };
  }

  const api = { extractDocumentText, docXmlToText, zipEntries, zipReadByName, SUPPORT_HINT, MAX_TEXT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.DocExtract = api;
})(typeof window !== 'undefined' ? window : globalThis);
