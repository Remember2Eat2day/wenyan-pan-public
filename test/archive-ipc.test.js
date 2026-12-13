'use strict';

/** 主进程归档 IPC 的本地验证：用假的 electron 模块驱动真实文件读写。 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wenyan-archive-'));
const workspace = path.join(tmp, 'workspace');
const trash = path.join(tmp, 'trash');
fs.mkdirSync(workspace, { recursive: true });
fs.mkdirSync(trash, { recursive: true });
const handlers = {};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { getPath: (name) => (name === 'userData' ? tmp : workspace), isPackaged: false },
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [workspace] }) },
      ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
      shell: {
        trashItem: (p) => { fs.renameSync(p, path.join(trash, 'item-' + Date.now() + '-' + Math.random().toString(36).slice(2))); },
        openPath: () => {}
      }
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const archive = require('../electron/archive.js');
archive.register();
Module._load = originalLoad;

const invoke = (name, payload) => handlers['wenyan-archive:' + name]({}, payload);

test('归档目录可设置且限制在选定工作目录内', () => {
  assert.strictEqual(archive.safeSegment('../../bad:name', 'fallback'), 'bad_name');
  const out = invoke('set-root', workspace);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(invoke('get-config').root, workspace);
});

test('保存任务、列出任务、读取原图均正常', () => {
  const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
  const manifest = {
    id: 'T_test001',
    examName: '高三月考',
    createdAt: 1000,
    files: [{ id: 'S1', name: '甲.png', result: { results: [{ qid: '16', score: 5 }] } }]
  };
  const saved = invoke('save-task', {
    examName: '高三月考',
    manifest,
    originals: [{ ownerId: 'S1', role: 'file', name: 'S1.png', bytes }]
  });
  assert.strictEqual(saved.ok, true);
  const list = invoke('list-tasks');
  assert.strictEqual(list.tasks.length, 1);
  assert.strictEqual(list.tasks[0].examName, '高三月考');
  assert.strictEqual(list.tasks[0].fileCount, 1);
  const loaded = invoke('load-task', 'T_test001');
  assert.strictEqual(loaded.ok, true);
  assert.strictEqual(loaded.originals.length, 1);
  assert.deepStrictEqual(Array.from(new Uint8Array(loaded.originals[0].bytes)), [1, 2, 3, 4]);
  assert.strictEqual(loaded.originals[0].ownerId, 'S1', '磁盘读回的原图必须带 ownerId，否则继续任务后答题卡不会恢复');
  assert.strictEqual(loaded.originals[0].role, 'file');
  assert.ok(Array.isArray(loaded.manifest.originalIndex) && loaded.manifest.originalIndex.length === 1,
    'manifest 必须保存原图归属索引');
});

test('继续任务：PDF 源文件与图片原图的归属都能从磁盘读回', () => {
  const bytes = new Uint8Array([9, 8, 7]).buffer;
  const pdfBytes = new Uint8Array([37, 80, 68, 70]).buffer;
  const manifest = {
    id: 'T_test_pdf',
    examName: 'PDF卷',
    originalIndex: [
      { name: 'S2.png', ownerId: 'S2', role: 'file' },
      { name: '_source_S2.pdf', ownerId: 'S2', role: 'pdf' }
    ],
    files: [{ id: 'S2', name: '第1页.png' }]
  };
  invoke('save-task', {
    examName: 'PDF卷',
    manifest,
    originals: [
      { ownerId: 'S2', role: 'file', name: 'S2.png', bytes },
      { ownerId: 'S2', role: 'pdf', name: '_source_S2.pdf', bytes: pdfBytes }
    ]
  });
  const loaded = invoke('load-task', 'T_test_pdf');
  const byRole = {};
  loaded.originals.forEach((o) => { byRole[o.role] = o; });
  assert.strictEqual(byRole.file.ownerId, 'S2');
  assert.strictEqual(byRole.pdf.ownerId, 'S2');
  assert.deepStrictEqual(Array.from(new Uint8Array(byRole.pdf.bytes)), [37, 80, 68, 70]);
});

test('更新任务与清理原图：成绩保留、原图进回收站', async () => {
  const loaded = invoke('load-task', 'T_test001');
  loaded.manifest.snapshot = { grading: { notes: '已更新' } };
  const updated = invoke('update-task', { taskId: 'T_test001', manifest: loaded.manifest });
  assert.strictEqual(updated.ok, true);

  const cleaned = await invoke('clean-originals', 'T_test001');
  assert.strictEqual(cleaned.ok, true);
  assert.strictEqual(cleaned.trashed, true);

  const taskDir = path.join(workspace, '高三月考', 'T_test001');
  assert.ok(fs.existsSync(path.join(taskDir, 'manifest.json')), 'manifest 不能删除');
  assert.ok(!fs.existsSync(path.join(taskDir, 'originals')), '原图目录应移走');
  const finalManifest = JSON.parse(fs.readFileSync(path.join(taskDir, 'manifest.json'), 'utf8'));
  assert.strictEqual(finalManifest.imagesCleaned, true);
  assert.strictEqual(finalManifest.files[0].result.results[0].score, 5);
  assert.strictEqual(finalManifest.snapshot.grading.notes, '已更新');
});

test('空快照不得覆盖已有任务档案，显式 intent 才允许合法清空', () => {
  const loaded = invoke('load-task', 'T_test001');
  assert.ok(loaded.manifest.files.length > 0, '前置任务应非空');
  const empty = JSON.parse(JSON.stringify(loaded.manifest));
  empty.files = [];
  empty.originalIndex = [];
  assert.throws(
    () => invoke('update-task', { taskId: 'T_test001', manifest: empty }),
    /拒绝用空快照覆盖已有任务档案/,
    '启动空壳态生成的空 manifest 必须被拒绝'
  );
  const after = invoke('load-task', 'T_test001');
  assert.strictEqual(after.manifest.files.length, 1, '被拒绝后磁盘 manifest 不应变化');
  assert.strictEqual(after.manifest.originalIndex.length, 1, '原图索引也不应被清空');

  const ok = invoke('update-task', { taskId: 'T_test001', manifest: empty, intent: 'replace-empty' });
  assert.strictEqual(ok.ok, true, '用户主动清空到 0 份时应允许');
  const cleared = invoke('load-task', 'T_test001');
  assert.strictEqual(cleared.manifest.files.length, 0);
});

test('非法任务编号被拒绝，不越出工作目录', async () => {
  assert.throws(() => invoke('load-task', '../T_test001'), /任务编号不合法/);
  await assert.rejects(() => invoke('clean-originals', 'a/b'), /任务编号不合法/);
});

test('整组改名：目录下所有任务的 manifest 同步迁移，原图仍可读', () => {
  for (let i = 1; i <= 2; i++) {
    const bytes = new Uint8Array([i, i + 1]).buffer;
    invoke('save-task', {
      examName: '整组测试',
      manifest: {
        id: 'T_group_' + i,
        examName: '整组测试',
        createdAt: 2000 + i,
        files: [{ id: 'S' + i, name: '卷' + i + '.png' }]
      },
      originals: [{ ownerId: 'S' + i, role: 'file', name: 'S' + i + '.png', bytes }]
    });
  }
  const renamed = invoke('rename-task-group', { from: '整组测试', to: '改名后的考试' });
  assert.strictEqual(renamed.ok, true);
  assert.strictEqual(renamed.renamed, 2);
  assert.strictEqual(fs.existsSync(path.join(workspace, '整组测试')), false, '旧目录应迁移走');
  const list = invoke('list-tasks');
  assert.strictEqual(list.tasks.filter((t) => t.examName === '改名后的考试').length, 2);
  const loaded = invoke('load-task', 'T_group_1');
  assert.strictEqual(loaded.manifest.examName, '改名后的考试');
  assert.strictEqual(loaded.originals.length, 1);
  assert.deepStrictEqual(Array.from(new Uint8Array(loaded.originals[0].bytes)), [1, 2]);
});

test('整组删除：等待目录真正移入回收站后才返回，程序内立即不再列出', async () => {
  const before = invoke('list-tasks').tasks.length;
  const removed = await invoke('delete-task-group', { name: '改名后的考试' });
  assert.strictEqual(removed.ok, true);
  assert.strictEqual(removed.deleted, 2);
  assert.strictEqual(removed.trashed, 2);
  const after = invoke('list-tasks').tasks;
  assert.strictEqual(after.length, before - 2);
  assert.strictEqual(after.filter((t) => t.examName === '改名后的考试').length, 0);
  // 关键回归：IPC 返回时目录必须已经不在工作目录，否则前端刷新会重新列出已删任务。
  assert.strictEqual(fs.existsSync(path.join(workspace, '改名后的考试')), false,
    '删除返回时任务目录必须已移走');
});

test('非法整组名称被拒绝，不会删除其它考试', async () => {
  assert.throws(() => invoke('rename-task-group', { from: '', to: '任意' }), /不能为空/);
  await assert.rejects(() => invoke('delete-task-group', { name: '不存在的考试' }), /未找到/);
  assert.strictEqual(invoke('list-tasks').tasks.length, 2);
});

test('移动单次任务：目录与 manifest 一起迁移，源组空目录被清理', () => {
  invoke('save-task', {
    examName: '源考试',
    manifest: { id: 'T_move_1', examName: '源考试', createdAt: 7000, files: [{ id: 'SM1', name: '卷.png' }] },
    originals: [{ ownerId: 'SM1', role: 'file', name: 'SM1.png', bytes: new Uint8Array([9]).buffer }]
  });
  invoke('save-task', {
    examName: '源考试',
    manifest: { id: 'T_move_2', examName: '源考试', createdAt: 7001, files: [{ id: 'SM2', name: '卷2.png' }] },
    originals: []
  });
  const moved = invoke('move-task', { taskId: 'T_move_1', to: '目标考试' });
  assert.strictEqual(moved.ok, true);
  assert.strictEqual(moved.from, '源考试');
  assert.strictEqual(moved.to, '目标考试');
  assert.strictEqual(fs.existsSync(path.join(workspace, '目标考试', 'T_move_1', 'manifest.json')), true);
  assert.strictEqual(fs.existsSync(path.join(workspace, '源考试', 'T_move_1')), false);
  assert.strictEqual(fs.existsSync(path.join(workspace, '源考试', 'T_move_2', 'manifest.json')), true);
  const loaded = invoke('load-task', 'T_move_1');
  assert.strictEqual(loaded.manifest.examName, '目标考试');
  assert.deepStrictEqual(Array.from(new Uint8Array(loaded.originals[0].bytes)), [9], '原图要随任务一起迁移');
  // 同考试内重复移动应被拒绝，且不破坏已有档案。
  assert.throws(() => invoke('move-task', { taskId: 'T_move_1', to: '目标考试' }), /无需移动/);
});

test('归档份数按续页合并后的答题卡计，不按 PDF 页数计', () => {
  const makePages = (count, perSheet, withResult) => Array.from({ length: count }, (_, i) => ({
    id: 'P' + i,
    name: '第' + (i + 1) + '页.png',
    continuation: i > 0 && i % perSheet !== 0,
    result: withResult ? { results: [{ qid: '16', status: 'review' }, { qid: '17', status: 'review' }] } : null
  }));
  invoke('save-task', {
    examName: '份数测试',
    manifest: { id: 'T_sheets_2', examName: '份数测试', createdAt: 5000, files: makePages(17, 2, false) },
    originals: []
  });
  invoke('save-task', {
    examName: '份数测试',
    manifest: { id: 'T_sheets_3', examName: '份数测试', createdAt: 5001, files: makePages(17, 3, true) },
    originals: []
  });
  const list = invoke('list-tasks').tasks;
  const t2 = list.find((t) => t.id === 'T_sheets_2');
  const t3 = list.find((t) => t.id === 'T_sheets_3');
  assert.deepStrictEqual([t2.fileCount, t2.sheetCount, t2.gradedCount, t2.reviewCount], [17, 9, 0, 0]);
  assert.deepStrictEqual([t3.fileCount, t3.sheetCount, t3.gradedCount, t3.reviewCount], [17, 6, 6, 12],
    '一份多页卡共享结果，已阅卷份数与待复核题数不能按页重复累加');
});

test('分批归档：索引连续累积、断批拒绝、单任务 500 文件上限', () => {
  const manifest = {
    id: 'T_batch_test', examName: '分批归档', createdAt: 8000,
    files: [{ id: 'B1', name: '1.jpg' }, { id: 'B2', name: '2.jpg' }]
  };
  const first = invoke('save-task', { examName: '分批归档', manifest,
    originals: [{ ownerId: 'B1', role: 'file', name: 'B1.jpg', bytes: new Uint8Array([1]).buffer }],
    batchIndex: 0, totalBatches: 2 });
  assert.strictEqual(first.done, false);
  assert.throws(() => invoke('save-task', { examName: '分批归档', manifest,
    originals: [], batchIndex: 0, totalBatches: 3 }), /归档批次不连续/,
    '不匹配的批次数应拒绝，不能让旧半批被新批次拼接');
  // 第 0 批可以重试，但重试会清理未完整保存的旧字节和索引，不会与后半批交叉拼接。
  const retry = invoke('save-task', { examName: '分批归档', manifest,
    originals: [{ ownerId: 'B2', role: 'file', name: 'B2.jpg', bytes: new Uint8Array([2]).buffer }],
    batchIndex: 0, totalBatches: 2 });
  assert.strictEqual(retry.done, false);
  const second = invoke('save-task', { examName: '分批归档', manifest,
    originals: [{ ownerId: 'B1', role: 'file', name: 'B1.jpg', bytes: new Uint8Array([1]).buffer }],
    batchIndex: 1, totalBatches: 2 });
  assert.strictEqual(second.done, true);
  const loaded = invoke('load-task', 'T_batch_test');
  assert.deepStrictEqual(loaded.manifest.originalIndex.map((o) => o.ownerId).sort(), ['B1', 'B2']);
  assert.strictEqual(loaded.originals.length, 2);
  assert.deepStrictEqual(loaded.originals.find((o) => o.name === 'B2.jpg') && Array.from(new Uint8Array(loaded.originals.find((o) => o.name === 'B2.jpg').bytes)), [2]);
  assert.strictEqual(loaded.manifest.archiveBatch, undefined);

  assert.throws(() => invoke('save-task', { examName: '容量边界',
    manifest: { id: 'T_too_many', files: Array.from({ length: 501 }, (_, i) => ({ id: 'P' + i })) }, originals: [] }),
    /超过上限 500/, '主进程也必须拒绝第 501 个文件');
  const exact = invoke('save-task', { examName: '容量边界',
    manifest: { id: 'T_exact_500', files: Array.from({ length: 500 }, (_, i) => ({ id: 'P' + i })) }, originals: [] });
  assert.strictEqual(exact.ok, true, '恰好 500 文件允许归档');
});

test('分批归档中断后，update-task 不得抹掉 archiveBatch 保护位（B2）', () => {
  const manifest = {
    id: 'T_batch_guard', examName: '分批保护', createdAt: 9000,
    files: [{ id: 'C1', name: '1.jpg' }, { id: 'C2', name: '2.jpg' }]
  };
  invoke('save-task', { examName: '分批保护', manifest,
    originals: [{ ownerId: 'C1', role: 'file', name: 'C1.jpg', bytes: new Uint8Array([1]).buffer }],
    batchIndex: 0, totalBatches: 2 });

  // 前端只认自己的任务快照，里面从来没有 archiveBatch（public/ 里零处读取）
  const snapshot = {
    id: 'T_batch_guard', examName: '分批保护', createdAt: 9000,
    files: manifest.files.slice(),
    originalIndex: [{ name: 'C1.jpg', ownerId: 'C1', role: 'file' }]
  };
  invoke('update-task', { manifest: snapshot });
  const kept = invoke('load-task', 'T_batch_guard');
  assert.ok(kept.manifest.archiveBatch, 'update-task 之后保护位必须还在，否则中断保护被静默解锁');
  assert.deepStrictEqual(
    [kept.manifest.archiveBatch.nextIndex, kept.manifest.archiveBatch.total], [1, 2],
    '保护位内容不能变形');

  // 保护位还在 → 从第 0 批重试会清掉半批旧字节，而不是与后半批拼成「看似完整」的档案
  const retry = invoke('save-task', { examName: '分批保护', manifest,
    originals: [{ ownerId: 'C2', role: 'file', name: 'C2.jpg', bytes: new Uint8Array([2]).buffer }],
    batchIndex: 0, totalBatches: 2 });
  assert.strictEqual(retry.done, false);
  const after = invoke('load-task', 'T_batch_guard');
  assert.deepStrictEqual(after.originals.map((o) => o.name), ['C2.jpg'],
    '旧半批的 C1.jpg 必须被清掉');
  assert.deepStrictEqual(after.manifest.originalIndex.map((o) => o.ownerId), ['C2']);
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
});
