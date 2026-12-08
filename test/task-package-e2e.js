'use strict';
/**
 * 任务包端到端冒烟（1.2.3）：mock Electron 的 app/dialog，用合成任务
 * 跑完整「归档 → 导出 → 空环境导入 → 复现」链路。全在临时目录，不碰用户数据。
 * 合成任务：17 份 / 8 题 / 3 张原图，含 result + omrResult + 人工校正。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'taskpkg-e2e-'));
const USERDATA = path.join(TMP, 'userdata');
const SRC_ROOT = path.join(TMP, 'src-root');
const EMPTY = path.join(TMP, 'empty-root');
[USERDATA, SRC_ROOT, EMPTY].forEach((d) => fs.mkdirSync(d, { recursive: true }));
function writeRootCfg(root) {
  fs.writeFileSync(path.join(USERDATA, 'archive-root.json'), JSON.stringify({ root }));
}
writeRootCfg(SRC_ROOT);

// mock electron（在 require archive.js 之前）
const electronPath = require.resolve('electron');
let savePath = '', openPath = '';
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    app: { getPath: () => USERDATA },
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: savePath }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [openPath] })
    },
    ipcMain: { handle: () => {} },
    shell: { openItem: () => {} }
  }
};

const archive = require('../electron/archive.js');
const { buildZip, parseZip } = require('../src/zip.js');
const P = require('../src/task-package.js');
const VERSION = require('../package.json').version;

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + '\n      ' + JSON.stringify(detail)); }
}

// 造合成归档任务：走真实 saveTask，走真实的 2GB/500 份校验
const TASK_ID = 'Tsynthetic1';
(function seed() {
  const files = [];
  for (let i = 0; i < 17; i++) {
    const id = 'f' + i;
    files.push({
      id, name: '第' + (i + 1) + '页.jpg', archiveName: id + '.jpg',
      status: 'done', columnCount: 1,
      result: { sheetId: id, status: 'done', studentName: '学生' + i, items: [{ qid: '1', score: 3, maxScore: 5 }] },
      omrResult: { sheetId: id, status: 'done', results: [{ qid: '2', score: 2, maxScore: 2 }] }
    });
  }
  const questions = [];
  for (let i = 1; i <= 8; i++) questions.push({ id: String(i), points: 5, type: 'exact', standard: 'A' + i, rubric: { text: '细则' + i } });
  const manifest = {
    id: TASK_ID, examName: '合成考试', createdAt: Date.now(), updatedAt: Date.now(),
    files, snapshot: { grading: { questions, materials: {}, confidenceThreshold: 0.75, rounding: 0.5 } },
    corrections: { 'f0': { '1': { answer: 'B', score: 4, note: '人工改分' } } },
    originalIndex: [], imagesCleaned: false
  };
  const originals = [0, 1, 2].map((i) => ({
    ownerId: 'f' + i, role: 'file', name: 'f' + i + '.jpg',
    bytes: new Uint8Array(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 0xFF, 0xD9]))
  }));
  const out = archive.saveTask({ examName: '合成考试', manifest, originals, batchIndex: 0, totalBatches: 1 });
  if (!out || !out.ok) throw new Error('合成任务创建失败：' + JSON.stringify(out));
})();

(async () => {
  console.log('\n[场景 1：精简包导出 → 空归档导入 → 成绩复现]');
  const est = archive.estimatePackageSize(TASK_ID, 'lite');
  check('可估算精简包体积', est.ok && est.bytes > 0, est);
  savePath = path.join(TMP, 'lite.zip');
  const ex = await archive.exportPackage({ taskId: TASK_ID, kind: 'lite', examName: '合成考试' });
  check('精简包导出成功', ex.ok && fs.existsSync(savePath), ex);
  const zipEntries = parseZip(fs.readFileSync(savePath));
  check('精简包不含 originals/', !Array.from(zipEntries.keys()).some((n) => n.indexOf('originals/') === 0), Array.from(zipEntries.keys()).slice(0, 5));
  const meta = JSON.parse(zipEntries.get(P.META_FILE).toString());
  check('包内版本=当前程序版本', meta.version === VERSION && meta.kind === 'lite', meta);

  writeRootCfg(EMPTY);
  openPath = savePath;
  const info = await archive.inspectPackage();
  check('检查包返回 taskId/类型', info.ok && info.taskId === TASK_ID && info.kind === 'lite', info);
  const imp = archive.importPackage({ token: info.token, conflict: 'new' });
  check('精简包导入成功', imp.ok && imp.taskId !== TASK_ID, imp);
  const restored = archive.loadTask(imp.taskId);
  check('导入后 manifest 完整（17 份 + 8 题）',
    restored.ok && restored.manifest.files.length === 17
    && restored.manifest.snapshot.grading.questions.length === 8,
    { ok: restored.ok, files: restored.manifest && restored.manifest.files.length });
  check('精简包标记 packageKind=lite', restored.manifest.packageKind === 'lite', restored.manifest.packageKind);
  check('精简包无原图', restored.originals.length === 0, restored.originals.length);
  check('逐题结果保留（result/omrResult）',
    restored.manifest.files[0].result && restored.manifest.files[0].omrResult,
    Object.keys(restored.manifest.files[0]));
  check('人工校正保留', !!restored.manifest.corrections.f0['1'], restored.manifest.corrections);

  console.log('\n[场景 2：完整包导出 → 导入 → 原图复现]');
  writeRootCfg(SRC_ROOT);
  const estFull = archive.estimatePackageSize(TASK_ID, 'full');
  check('完整包体积 > 精简包', estFull.ok && estFull.bytes > est.bytes, { lite: est.bytes, full: estFull.bytes });
  savePath = path.join(TMP, 'full.zip');
  const exFull = await archive.exportPackage({ taskId: TASK_ID, kind: 'full', examName: '合成考试' });
  check('完整包导出成功', exFull.ok && fs.existsSync(savePath), exFull);
  const fullEntries = parseZip(fs.readFileSync(savePath));
  const origCount = Array.from(fullEntries.keys()).filter((n) => n.indexOf('originals/') === 0).length;
  check('完整包含全部原图（3）', origCount === 3, { origCount });

  writeRootCfg(EMPTY);
  openPath = savePath;
  const infoFull = await archive.inspectPackage();
  const impFull = archive.importPackage({ token: infoFull.token, conflict: 'new' });
  const restoredFull = archive.loadTask(impFull.taskId);
  check('完整包导入后原图可回看', impFull.ok && restoredFull.originals.length === 3,
    { ok: impFull.ok, originals: restoredFull.originals.length });
  check('完整包标记 packageKind=full', restoredFull.manifest.packageKind === 'full', restoredFull.manifest.packageKind);

  console.log('\n[场景 3：同名 taskId 默认另存不覆盖]');
  const tasks = archive.listTasks().tasks;
  check('两次导入共存（不同 ID）', tasks.length === 2 && tasks[0].id !== tasks[1].id, tasks.map((t) => t.id));

  console.log('\n[场景 4：带 archiveBatch 的任务拒绝打包]');
  writeRootCfg(SRC_ROOT);
  const batchDir = path.join(SRC_ROOT, '批量测试', 'Tbatch');
  fs.mkdirSync(batchDir, { recursive: true });
  const batchManifest = JSON.parse(fs.readFileSync(path.join(SRC_ROOT, '合成考试', TASK_ID, 'manifest.json'), 'utf8'));
  batchManifest.id = 'Tbatch';
  batchManifest.archiveBatch = { nextIndex: 1, total: 2 };
  fs.writeFileSync(path.join(batchDir, 'manifest.json'), JSON.stringify(batchManifest));
  const batchEx = await archive.exportPackage({ taskId: 'Tbatch', kind: 'lite' });
  check('未完成批次被拒绝且文案准确',
    !batchEx.ok && /尚未归档完成，请等全部批次保存后再打包/.test(batchEx.message), batchEx);

  console.log('\n[场景 5：高版本包明确拒绝]');
  const highZip = buildZip([
    { name: P.META_FILE, data: Buffer.from(JSON.stringify(P.makePackageMeta({ version: '99.0.0', taskId: 'X', kind: 'lite' }))) },
    { name: P.MANIFEST_FILE, data: Buffer.from('{"id":"X"}') }
  ]);
  const highPath = path.join(TMP, 'high.zip');
  fs.writeFileSync(highPath, highZip);
  openPath = highPath;
  const highInfo = await archive.inspectPackage();
  check('高版本包给出 PACKAGE_NEWER', !highInfo.ok && highInfo.reason === 'PACKAGE_NEWER' && highInfo.version === '99.0.0', highInfo);

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项\n');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
