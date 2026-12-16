/* ============================================================
 * 零依赖 XLSX 生成器（浏览器 / Node 均可运行）
 *
 * 输出标准 Office Open XML（.xlsx）：一个 store 模式的 ZIP 包，
 * 内含 workbook / worksheets / styles 等 XML。不压缩、不依赖任何库，
 * Excel / WPS / LibreOffice 均可直接打开，中文用 UTF-8 inlineStr。
 *
 * 用法：
 *   const bytes = Xlsx.build({
 *     sheets: [
 *       { name: '得分明细', columns: ['姓名','题号','得分'], rows: [['张三','16（2）',5]] }
 *     ]
 *   });
 *   // bytes 为 Uint8Array，直接交给 Blob 下载即可
 * ============================================================ */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Xlsx = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------------- CRC32 ---------------- */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      var c = (crc ^ bytes[i]) & 0xFF;
      crc = (crc >>> 8) ^ CRC_TABLE[c];
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /* ---------------- UTF-8 编码 ---------------- */
  function utf8(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    // 兜底：手写 UTF-8 编码（覆盖4字节代理对）
    var s = String(str), out = [], i = 0;
    while (i < s.length) {
      var c = s.charCodeAt(i++);
      if (c >= 0xD800 && c <= 0xDBFF && i < s.length) {
        var c2 = s.charCodeAt(i++);
        if (c2 >= 0xDC00 && c2 <= 0xDFFF) c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
        else i--;
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      else if (c < 0x10000) out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      else out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 0x3F), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
    }
    return new Uint8Array(out);
  }

  /* ---------------- ZIP（store 模式） ---------------- */
  function concatBytes(parts) {
    var total = 0;
    for (var i = 0; i < parts.length; i++) total += parts[i].length;
    var out = new Uint8Array(total), off = 0;
    for (var j = 0; j < parts.length; j++) { out.set(parts[j], off); off += parts[j].length; }
    return out;
  }

  /** files: [{ name:String, data:Uint8Array }] → Uint8Array(zip) */
  function zipStore(files) {
    var locals = [], centrals = [], offset = 0;
    files.forEach(function (file) {
      var nameBytes = utf8(file.name);
      var data = file.data;
      var crc = crc32(data);
      var size = data.length;

      var lh = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);   // local file header signature
      lv.setUint16(4, 20, true);            // version needed
      lv.setUint16(6, 0x0800, true);        // flag: UTF-8 filename
      lv.setUint16(8, 0, true);             // method: store
      lv.setUint16(10, 0, true);            // mod time
      lv.setUint16(12, 0x0021, true);       // mod date: 1980-01-01
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);         // compressed size
      lv.setUint32(22, size, true);         // uncompressed size
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);            // extra length
      lh.set(nameBytes, 30);
      locals.push(lh, data);

      var ch = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);    // central directory signature
      cv.setUint16(4, 20, true);            // version made by
      cv.setUint16(6, 20, true);            // version needed
      cv.setUint16(8, 0x0800, true);        // flag
      cv.setUint16(10, 0, true);            // method
      cv.setUint16(12, 0, true);            // mod time
      cv.setUint16(14, 0x0021, true);       // mod date
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);            // extra length
      cv.setUint16(32, 0, true);            // comment length
      cv.setUint16(34, 0, true);            // disk number
      cv.setUint16(36, 0, true);            // internal attrs
      cv.setUint32(38, 0, true);            // external attrs
      cv.setUint32(42, offset, true);       // local header offset
      ch.set(nameBytes, 46);
      centrals.push(ch);

      offset += lh.length + data.length;
    });

    var cdSize = 0;
    for (var i = 0; i < centrals.length; i++) cdSize += centrals[i].length;
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);      // EOCD signature
    ev.setUint16(4, 0, true);               // disk number
    ev.setUint16(6, 0, true);               // disk with CD
    ev.setUint16(8, files.length, true);    // entries on disk
    ev.setUint16(10, files.length, true);   // total entries
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);              // comment length

    return concatBytes(locals.concat(centrals, [eocd]));
  }

  /* ---------------- XML 辅助 ---------------- */
  function escapeXml(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function colLetter(n) {
    var s = '';
    n = Math.max(1, Math.round(n));
    while (n > 0) {
      var m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function safeSheetName(name, used) {
    var s = String(name || 'Sheet').replace(/[\[\]:*?\/\\]/g, '_').slice(0, 31) || 'Sheet';
    var base = s, i = 2;
    while (used.indexOf(s) >= 0) { s = (base.slice(0, 28)) + '_' + (i++); }
    used.push(s);
    return s;
  }

  function isNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  /**
   * 从班级文字里提取数字：'5班' / '高三5班' / '高二（3）班' → 5 / 3。
   * 无数字时返回空串（让单元格留空）。
   */
  function classNumber(v) {
    var s = toHalfWidthLocal(v);
    var m = s.match(/(\d+)/);
    return m ? Number(m[1]) : '';
  }

  function toHalfWidthLocal(str) {
    return String(str === undefined || str === null ? '' : str)
      .replace(/[\uFF01-\uFF5E]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xfee0); })
      .replace(/\u3000/g, ' ');
  }

  /**
   * 题号 → 表头数值列号：
   *   '1' / 'Q1' / '第15题' → 1 / 15
   *   '16（2）' / '16(2)' / '16②' / '16.2' → 16.2
   * @returns {Number|null} 无法解析返回 null
   */
  function qidToNumber(raw) {
    var s = toHalfWidthLocal(raw).trim();
    if (!s) return null;
    // 圈码小问
    var circled = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫';
    var ci = -1;
    for (var i = 0; i < s.length; i++) {
      if (circled.indexOf(s.charAt(i)) >= 0) { ci = circled.indexOf(s.charAt(i)) + 1; break; }
    }
    var sub = '';
    if (ci > 0) {
      sub = String(ci);
      s = s.replace(/[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]/g, '');
    }
    // 点号/顿号小数写法，或括号小问 16(2) / 16（2）（全角已被转成半角）
    var pm = s.match(/(\d+)\s*[.、]\s*(\d+)/);
    if (pm && !sub) { sub = pm[2]; }
    if (!sub) {
      var bm2 = s.match(/(\d+)\s*\(\s*(\d+)\s*\)/);
      if (bm2) sub = bm2[2];
    }
    var bm = s.match(/(\d+)/);
    if (!bm) return null;
    var base = bm[1];
    if (sub) return Number(base + '.' + sub);
    return Number(base);
  }

  function cellXml(ref, value, styleId) {
    var sAttr = styleId ? ' s="' + styleId + '"' : '';
    if (isNumber(value)) return '<c r="' + ref + '"' + sAttr + '><v>' + value + '</v></c>';
    var text = value === undefined || value === null ? '' : String(value);
    if (!text) return '<c r="' + ref + '"' + sAttr + '/>';
    return '<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t xml:space="preserve">' + escapeXml(text) + '</t></is></c>';
  }

  function sheetXml(sheet) {
    var columns = Array.isArray(sheet.columns) ? sheet.columns : [];
    var rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    var headerRows = sheet.headerRows === undefined ? 1 : Math.max(0, Math.round(sheet.headerRows));
    // grid 模式：整表等线10+居中+四周细边框（对应"成绩登记表"这类打印表格）
    var grid = !!sheet.grid;
    var gridStyle = 2;

    var out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'];

    // 2.8.x 页面设置：横向打印 + 按宽度缩放到一页宽（fitToPage 需写在 sheetPr 里）
    var page = sheet.page && typeof sheet.page === 'object' ? sheet.page : null;
    if (page && page.fitToWidth) {
      out.push('<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');
    }

    // 冻结：非 grid 默认冻表头；grid 模式仅在显式给 freezeX/freezeY 时冻结（登记表默认不动）。
    // 2.8.x 评分明细需要「表头+姓名列」双向冻结。
    var fx = Math.max(0, Math.round(sheet.freezeX || 0));
    var fy = sheet.freezeY !== undefined ? Math.max(0, Math.round(sheet.freezeY)) : (grid ? 0 : headerRows);
    if (fx || fy) {
      var activePane = (fx && fy) ? 'bottomRight' : (fy ? 'bottomLeft' : 'topRight');
      out.push('<sheetViews><sheetView workbookViewId="0"><pane' +
        (fx ? ' xSplit="' + fx + '"' : '') + (fy ? ' ySplit="' + fy + '"' : '') +
        ' topLeftCell="' + colLetter(fx + 1) + (fy + 1) + '" activePane="' + activePane +
        '" state="frozen"/></sheetView></sheetViews>');
    }

    // 列宽
    if (columns.length) {
      out.push('<cols>');
      columns.forEach(function (col, i) {
        var width = (col && col.width) || 16;
        out.push('<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + width + '" customWidth="1"/>');
      });
      out.push('</cols>');
    }

    // grid 模式下按最大列数补齐每行的空单元格，保证边框连续
    var maxCols = 0;
    if (grid) {
      rows.forEach(function (row) { maxCols = Math.max(maxCols, Array.isArray(row) ? row.length : 0); });
    }

    // 2.8.x 逐格样式/行高：单元格可写 {v, s} 对象指定样式；rowHeights 与 rows 对齐（null=默认）
    var rowHeights = Array.isArray(sheet.rowHeights) ? sheet.rowHeights : null;
    out.push('<sheetData>');
    rows.forEach(function (row, ri) {
      var cells = Array.isArray(row) ? row : [];
      var styleId = grid ? (sheet.headerStyle && ri < headerRows ? sheet.headerStyle : gridStyle)
        : (ri < headerRows ? 1 : 0);
      var nCols = grid ? maxCols : cells.length;
      var rh = rowHeights && rowHeights[ri];
      var rowXml = '<row r="' + (ri + 1) + '"' + (rh ? ' ht="' + rh + '" customHeight="1"' : '') + '>';
      for (var ci = 0; ci < nCols; ci++) {
        var cell = cells[ci];
        if (cell && typeof cell === 'object' && !Array.isArray(cell) && ('v' in cell || 's' in cell)) {
          rowXml += cellXml(colLetter(ci + 1) + (ri + 1), cell.v, cell.s !== undefined ? cell.s : styleId);
        } else {
          rowXml += cellXml(colLetter(ci + 1) + (ri + 1), cell, styleId);
        }
      }
      rowXml += '</row>';
      out.push(rowXml);
    });
    out.push('</sheetData>');
    // 自动筛选（CT_Worksheet 顺序：sheetData → autoFilter → mergeCells）
    if (sheet.filter) out.push('<autoFilter ref="' + escapeXml(String(sheet.filter)) + '"/>');
    if (Array.isArray(sheet.merges) && sheet.merges.length) {
      out.push('<mergeCells count="' + sheet.merges.length + '">' +
        sheet.merges.map(function (m) { return '<mergeCell ref="' + escapeXml(String(m)) + '"/>'; }).join('') +
        '</mergeCells>');
    }
    // 页面设置（CT_Worksheet 顺序：… autoFilter → mergeCells → printOptions → pageMargins → pageSetup → rowBreaks）
    if (page) {
      var mg = page.margins || {};
      var num = function (v, d) { return v === undefined || v === null ? d : v; };
      if (page.center) out.push('<printOptions horizontalCentered="1"/>');
      out.push('<pageMargins left="' + num(mg.left, 0.7) + '" right="' + num(mg.right, 0.7) +
        '" top="' + num(mg.top, 0.75) + '" bottom="' + num(mg.bottom, 0.75) +
        '" header="' + num(mg.header, 0.3) + '" footer="' + num(mg.footer, 0.3) + '"/>');
      out.push('<pageSetup paperSize="' + num(page.paperSize, 9) + '" orientation="' +
        (page.orientation === 'landscape' ? 'landscape' : 'portrait') + '"' +
        (page.fitToWidth ? ' fitToWidth="' + num(page.fitToWidth, 1) + '" fitToHeight="' + num(page.fitToHeight, 0) + '"' : '') +
        '/>');
    }
    // 手动分页符（写在 rowBreaks 里：id 是「在这行之后分页」的行号，1 起）
    if (Array.isArray(sheet.rowBreaks) && sheet.rowBreaks.length) {
      out.push('<rowBreaks count="' + sheet.rowBreaks.length + '" manualBreakCount="' + sheet.rowBreaks.length + '">' +
        sheet.rowBreaks.map(function (id) { return '<brk id="' + id + '" max="16383" man="1"/>'; }).join('') +
        '</rowBreaks>');
    }
    out.push('</worksheet>');
    return out.join('');
  }

  var STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="5">' +
    '<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>' +
    '<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>' +
    '<font><sz val="10"/><color theme="1"/><name val="等线"/><family val="3"/><charset val="134"/></font>' +
    '<font><b/><sz val="10"/><color theme="1"/><name val="等线"/><family val="3"/><charset val="134"/></font>' +
    '<font><sz val="9"/><color theme="1"/><name val="等线"/><family val="3"/><charset val="134"/></font>' +
    '</fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFE8EFEA"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="7">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

  var RELS_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  /**
   * 构建 xlsx。
   * @param {Object} o
   * @param {Array} o.sheets [{ name, columns:[{title,width}|String], rows:[[...]], headerRows }]
   * @returns {Uint8Array}
   */
  function build(o) {
    o = o || {};
    var sheets = Array.isArray(o.sheets) && o.sheets.length ? o.sheets : [{ name: 'Sheet1', rows: [] }];
    var usedNames = [];
    var names = sheets.map(function (s) { return safeSheetName(s.name, usedNames); });

    // [Content_Types].xml
    var ct = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="xml" ContentType="application/xml"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'];
    for (var i = 0; i < sheets.length; i++) {
      ct.push('<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>');
    }
    ct.push('</Types>');

    // workbook.xml
    var wb = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      '<sheets>'];
    for (var s = 0; s < sheets.length; s++) {
      wb.push('<sheet name="' + escapeXml(names[s]) + '" sheetId="' + (s + 1) + '" r:id="rId' + (s + 1) + '"/>');
    }
    wb.push('</sheets></workbook>');

    // workbook.xml.rels：worksheet 用 rId1..rIdN，styles 用 rId(N+1)
    var wr = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'];
    for (var k = 0; k < sheets.length; k++) {
      wr.push('<Relationship Id="rId' + (k + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (k + 1) + '.xml"/>');
    }
    wr.push('<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>');
    wr.push('</Relationships>');

    // 组装文件
    var files = [
      { name: '[Content_Types].xml', data: utf8(ct.join('')) },
      { name: '_rels/.rels', data: utf8(RELS_XML) },
      { name: 'xl/workbook.xml', data: utf8(wb.join('')) },
      { name: 'xl/_rels/workbook.xml.rels', data: utf8(wr.join('')) },
      { name: 'xl/styles.xml', data: utf8(STYLES_XML) }
    ];
    sheets.forEach(function (sheet, idx) {
      files.push({ name: 'xl/worksheets/sheet' + (idx + 1) + '.xml', data: utf8(sheetXml(sheet)) });
    });

    return zipStore(files);
  }

  return {
    crc32: crc32,
    utf8: utf8,
    zipStore: zipStore,
    escapeXml: escapeXml,
    colLetter: colLetter,
    classNumber: classNumber,
    qidToNumber: qidToNumber,
    sheetXml: sheetXml,
    build: build
  };
});
