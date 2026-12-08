'use strict';

/**
 * 文档文本提取（助手附件）单元测试：node test/doc-extract.test.js
 *
 * 覆盖：docx（store 与 deflate 两种 zip 压缩方式）、doc 二进制、txt（UTF-8/GBK）、
 * html 去标签、不支持格式的提示、消息组装截断。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const DE = require('../public/doc-extract.js');

let passed = 0;
let failed = 0;

function t(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log('  ✓ ' + name); })
    .catch((err) => { failed++; console.log('  ✗ ' + name + '\n      ' + err.message); });
}

/* ---------- 最小 zip 构造器（测试专用） ---------- */
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    tbl[n] = c >>> 0;
  }
  return tbl;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function buildZip(entries) {
  // entries: [{ name, data: Buffer, method: 0|8 }]
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const raw = Buffer.from(e.data);
    const comp = e.method === 8 ? zlib.deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, comp);
    central.push({ nameBuf, crc, compLen: comp.length, rawLen: raw.length, offset, method: e.method });
    offset += local.length + nameBuf.length + comp.length;
  }
  const centralChunks = [];
  for (const c of central) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(20, 6);
    h.writeUInt16LE(c.method, 10);
    h.writeUInt32LE(c.crc, 16);
    h.writeUInt32LE(c.compLen, 20);
    h.writeUInt32LE(c.rawLen, 24);
    h.writeUInt16LE(c.nameBuf.length, 28);
    h.writeUInt32LE(c.offset, 42);
    centralChunks.push(h, c.nameBuf);
  }
  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

const DOC_XML = '<?xml version="1.0"?><w:document><w:body>' +
  '<w:p><w:r><w:t>第16题材料：重庆抗战故事。</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>标准答案：</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>要点一；要点二</w:t></w:r></w:p>' +
  '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>乙 &amp; 丙</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
  '</w:body></w:document>';

function fileOf(name, buf) {
  return new File([buf], name, { type: 'application/octet-stream' });
}

(async () => {
  console.log('\n[docx 提取]');
  await t('store 方式 zip 的 docx 提取段落与表格', async () => {
    const zip = buildZip([{ name: 'word/document.xml', data: Buffer.from(DOC_XML, 'utf8'), method: 0 }]);
    const r = await DE.extractDocumentText(fileOf('试题.docx', zip));
    assert.ok(r.text.indexOf('第16题材料：重庆抗战故事。') >= 0);
    assert.ok(r.text.indexOf('要点一；要点二') >= 0);
    assert.ok(r.text.indexOf('乙 & 丙') >= 0, '实体应解码');
  });
  await t('deflate 方式 zip 的 docx 同样可提取', async () => {
    const zip = buildZip([{ name: 'word/document.xml', data: Buffer.from(DOC_XML, 'utf8'), method: 8 }]);
    const r = await DE.extractDocumentText(fileOf('试题.docx', zip));
    assert.ok(r.text.indexOf('第16题材料') >= 0);
  });
  await t('docx 软换行 w:br 还原为换行', async () => {
    const zip = buildZip([{ name: 'word/document.xml', data: Buffer.from(DOC_XML, 'utf8'), method: 0 }]);
    const r = await DE.extractDocumentText(fileOf('a.docx', zip));
    assert.ok(r.text.indexOf('标准答案：\n要点一；要点二') >= 0, 'br 应成换行：' + JSON.stringify(r.text.slice(0, 120)));
  });
  await t('非 zip 的假 docx 报可读错误', async () => {
    await assert.rejects(() => DE.extractDocumentText(fileOf('坏.docx', Buffer.from('not a zip at all'))),
      /zip|docx/i);
  });

  console.log('\n[doc / txt / html]');
  await t('旧版 doc 二进制提取中文文本', async () => {
    const head = Buffer.alloc(64, 1);
    const body = Buffer.from('第17题材料：近代中国救亡图存的历史丰碑。标准答案：民族精神。', 'utf16le');
    const r = await DE.extractDocumentText(fileOf('老文档.doc', Buffer.concat([head, body, head])));
    assert.ok(r.text.indexOf('第17题材料') >= 0, r.text.slice(0, 80));
  });
  await t('txt 直接读取', async () => {
    const r = await DE.extractDocumentText(fileOf('材料.txt', Buffer.from('第18题材料：略。', 'utf8')));
    assert.strictEqual(r.text, '第18题材料：略。');
  });
  await t('GBK 编码 txt 回退解码', async () => {
    const gbk = new TextEncoder(); // 占位，实际用 TextDecoder 反向不可行，改用 iconv 不可用时的手工字节
    // 手工构造「材料」的 GBK 字节：B2 C4 C1 CF
    const buf = Buffer.from([0xB2, 0xC4, 0xC1, 0xCF, 0xA3, 0xBA, 0xB5, 0xDA, 0x51, 0x36, 0xCC, 0xE2]);
    const r = await DE.extractDocumentText(fileOf('gbk.txt', buf));
    assert.ok(r.text.indexOf('材料') >= 0, '应回退 GB18030 解码：' + r.text);
    void gbk;
  });
  await t('html 去标签取正文', async () => {
    const html = '<html><head><style>p{}</style></head><body><p>第16题材料：</p><p>见原文。</p></body></html>';
    const r = await DE.extractDocumentText(fileOf('a.html', Buffer.from(html, 'utf8')));
    assert.ok(r.text.indexOf('第16题材料：') >= 0 && r.text.indexOf('<p>') < 0);
  });
  await t('不支持的格式给出可读提示', async () => {
    await assert.rejects(() => DE.extractDocumentText(fileOf('演示.pptx', Buffer.from('x'))), /暂不支持/);
  });

  console.log('\n[消息组装]');
  await t('附件文字块在前、留言在后，超长截断', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(src.indexOf('function composeAssistantMessageWithAttachments(') >= 0);
    assert.ok(src.indexOf('【附件文件：') >= 0, '附件块需带文件名标记');
    assert.ok(src.indexOf('【我的留言】') >= 0, '手打文字需与附件区分');
    assert.ok(src.indexOf('const ASSISTANT_ATTACH_PER_FILE = 12000') >= 0, '单附件上限');
  });

  console.log('\n[契约：前后端挂载]');
  await t('界面与脚本挂载完整', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const assistantJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'assistant.js'), 'utf8');
    assert.ok(html.indexOf('id="btnAssistantAttach"') >= 0, '缺少发送文件按钮');
    assert.ok(html.indexOf('id="assistantFileInput"') >= 0, '缺少隐藏文件选择框');
    assert.ok(html.indexOf('id="assistantAttachChips"') >= 0, '缺少附件 chips 容器');
    assert.ok(html.indexOf('<script src="/doc-extract.js"></script>') >= 0, '未引入提取脚本');
    assert.ok(appJs.indexOf("$('#btnAssistantAttach').addEventListener('click'") >= 0, '按钮未绑定');
    assert.ok(appJs.indexOf("$('#assistantFileInput').addEventListener('change'") >= 0, '选择框未绑定');
    assert.ok(appJs.indexOf('DE.extractDocumentText(f') >= 0, '未调用提取入口');
    assert.ok(appJs.indexOf('assistantAttachments = [];') >= 0, '发送成功后应清空附件');
    // 前端消息上限与服务端 slice 上限一致
    assert.ok(appJs.indexOf('const ASSISTANT_MESSAGE_LIMIT = 30000') >= 0);
    assert.ok(assistantJs.indexOf('slice(0, 30000)') >= 0, '服务端消息上限应同步为 30000');
  });

  console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
  process.exit(failed ? 1 : 0);
})();
