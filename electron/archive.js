'use strict';
/**
 * 桌面版任务归档服务（主进程）。
 * 所有文件读写都限制在用户选定的工作目录内，渲染进程只能通过 preload 暴露的接口调用。
 * 归档目录不放在安装目录，避免升级 / 卸载 / 权限问题。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, dialog, ipcMain, shell } = require('electron');
const { createRecovery, sanitize } = require('./recovery');
const recovery = createRecovery({ assertRoot, findTaskDir, safeSegment, dialog, configPath });
const { buildZip, parseZip } = require('../src/zip');
const { META_FILE, MANIFEST_FILE, makePackageMeta, validatePackage, compareVersions } = require('../src/task-package');

const CONFIG_NAME = 'archive-root.json';
const INDEX_NAME = 'archive-index.json';
const VERSION = require('../package.json').version; // 任务包元信息里的程序版本（1.2.3）
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

function configPath() {
  return path.join(app.getPath('userData'), CONFIG_NAME);
}

function readConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    return raw && typeof raw.root === 'string' ? raw.root : '';
  } catch (_) { return ''; }
}

function writeConfig(root) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  const tmp = configPath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ root }, null, 2), 'utf8');
  fs.renameSync(tmp, configPath());
}

function safeSegment(raw, fallback) {
  let s = String(raw === undefined || raw === null ? '' : raw).trim();
  s = s.replace(/[\\/:*?"<>|\x00-\x1F]/g, '_').replace(/\.\./g, '_').replace(/_{2,}/g, '_');
  s = s.replace(/\s+/g, ' ').replace(/^[._\s]+|[._\s]+$/g, '');
  if (s.length > 80) s = s.slice(0, 80);
  return s || fallback;
}

function safeFileName(raw, fallback) {
  const base = path.basename(String(raw === undefined || raw === null ? '' : raw)).replace(/[\\/:*?"<>|\x00-\x1F]/g, '_');
  return safeSegment(base, fallback);
}

function assertRoot() {
  const root = readConfig();
  if (!root || !fs.existsSync(root)) throw new Error('尚未设置任务归档目录，请先在答卷导入里选择工作目录');
  return root;
}

function checkWritable(dir) {
  const probe = path.join(dir, '.wenyan-write-test-' + Date.now());
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch (_) { return false; }
}

function taskDirOf(root, examName, taskId) {
  if (!TASK_ID_RE.test(String(taskId || ''))) throw new Error('任务编号不合法');
  return path.join(root, safeSegment(examName, '未命名考试'), String(taskId));
}

function findTaskDir(taskId) {
  if (!TASK_ID_RE.test(String(taskId || ''))) throw new Error('任务编号不合法');
  const root = assertRoot();
  const groups = fs.readdirSync(root, { withFileTypes: true });
  for (const g of groups) {
    if (!g.isDirectory() || g.name.startsWith('.')) continue;
    const dir = path.join(root, g.name, String(taskId));
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) continue;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      if (m && m.id === taskId) return dir;
    } catch (_) { /* 跳过损坏的档案 */ }
  }
  throw new Error('找不到该任务档案：' + taskId);
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const isTask = path.basename(file) === 'manifest.json';
  const tmp = file + '.' + require('node:crypto').randomUUID() + '.tmp';
  fs.writeFileSync(tmp, isTask ? sanitize(value) : JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, file);
  if (isTask) recovery.record(path.dirname(file), value);
}

/** 读取并解析 JSON 文件：单个档案损坏不应抛出裸异常中断整个列表。 */
function safeReadJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error((label || '档案') + '读取失败或已损坏：' + (e && e.message ? e.message : String(e)));
  }
}

function directorySize(dir) {
  let total = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      total += e.isDirectory() ? directorySize(p) : fs.statSync(p).size;
    }
  } catch (_) { /* noop */ }
  return total;
}

function summarize(dir, manifest) {
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  // files 是「页」；一份答题卡可能由若干续页组成。续页之间共享同一份阅卷结果，
  // 因此份数、已阅卷份数与提示题数（review 字段，新数据恒为 0，仅为兼容历史归档）
  // 都必须按份统计，不能按页重复累加。
  let sheets = 0;
  let graded = 0;
  let review = 0;
  let inSheet = false;
  let sheetHasGrade = false;
  let sheetHasReview = false;
  files.forEach((f) => {
    if (!inSheet || !f || !f.continuation) {
      sheets++;
      inSheet = true;
      sheetHasGrade = false;
      sheetHasReview = false;
    }
    const res = f && f.result;
    if (res && !sheetHasGrade) {
      graded++;
      sheetHasGrade = true;
    }
    if (res && !sheetHasReview && Array.isArray(res.results)) {
      review += res.results.filter((r) => r && r.status === 'review').length;
      sheetHasReview = true;
    }
  });
  return {
    id: manifest.id,
    examName: manifest.examName || path.basename(path.dirname(dir)),
    createdAt: Number(manifest.createdAt) || 0,
    updatedAt: Number(manifest.updatedAt) || Date.now(),
    fileCount: files.length,
    sheetCount: sheets,
    gradedCount: graded,
    reviewCount: review,
    imagesCleaned: !!manifest.imagesCleaned,
    cleanedAt: Number(manifest.cleanedAt) || 0,
    // 阅卷口径（1.2.27）：任务列表卡片要显示这场考试是按哪门课判的。
    stage: String((manifest.snapshot && manifest.snapshot.grading && manifest.snapshot.grading.stage) || ''),
    subject: String((manifest.snapshot && manifest.snapshot.grading && manifest.snapshot.grading.subject) || ''),
    sizeBytes: directorySize(path.join(dir, 'originals'))
  };
}

async function chooseRoot() {
  const result = await dialog.showOpenDialog({
    title: '选择任务归档工作目录',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: readConfig() || app.getPath('documents')
  });
  if (result.canceled || !result.filePaths || !result.filePaths.length) {
    return { ok: false, canceled: true };
  }
  const root = result.filePaths[0];
  if (!checkWritable(root)) {
    return { ok: false, message: '该目录不可写，请换一个目录' };
  }
  try { writeConfig(root); } catch (e) {
    return { ok: false, message: '无法保存目录设置：' + e.message };
  }
  return { ok: true, root };
}

function getConfig() {
  const root = readConfig();
  return { ok: true, root: root || '', ready: !!root && fs.existsSync(root) };
}

function setRoot(input) {
  const root = String(input || '').trim();
  if (!root) return { ok: false, message: '目录不能为空' };
  if (!checkWritable(root)) return { ok: false, message: '该目录不可写，请换一个目录' };
  try { writeConfig(root); } catch (e) { return { ok: false, message: '无法保存目录设置：' + e.message }; }
  return { ok: true, root };
}

function listTasks() {
  const root = assertRoot();
  const out = [];
  for (const g of fs.readdirSync(root, { withFileTypes: true })) {
    if (!g.isDirectory() || g.name.startsWith('.')) continue;
    const groupDir = path.join(root, g.name);
    for (const t of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!t.isDirectory()) continue;
      const dir = path.join(groupDir, t.name);
      const file = path.join(dir, 'manifest.json');
      if (!fs.existsSync(file)) continue;
      try {
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!manifest || !manifest.id) continue;
        out.push(summarize(dir, manifest));
      } catch (_) { /* 跳过损坏的档案 */ }
    }
  }
  out.sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));
  return { ok: true, root, tasks: out };
}

function saveTask(payload) {
  const root = assertRoot();
  const examName = safeSegment(payload && payload.examName, '未命名考试');
  const manifest = payload && payload.manifest;
  if (!manifest || !manifest.id) throw new Error('任务档案缺少编号');
  const taskId = String(manifest.id);
  const dir = taskDirOf(root, examName, taskId);
  const totalBatches = Math.max(1, Math.floor(Number(payload.totalBatches) || 1));
  const batchIndex = Math.floor(Number(payload.batchIndex) || 0);
  if (!Number.isInteger(batchIndex) || batchIndex < 0 || batchIndex >= totalBatches) throw new Error('归档批次编号不合法');
  let previous = null;
  if (fs.existsSync(path.join(dir, 'manifest.json'))) {
    previous = safeReadJson(path.join(dir, 'manifest.json'), '任务档案');
  }
  if (batchIndex > 0) {
    if (!previous || previous.id !== taskId || Number(previous.archiveBatch && previous.archiveBatch.nextIndex) !== batchIndex
      || Number(previous.archiveBatch && previous.archiveBatch.total) !== totalBatches) {
      throw new Error('归档批次不连续，请从第一批重新保存，避免原图索引丢失');
    }
  }
  if (batchIndex === 0 && previous && previous.archiveBatch
    && Number(previous.archiveBatch.total) !== totalBatches) {
    throw new Error('归档批次不连续，原保存计划的批次总数不同，请新建任务后重试');
  }
  if (batchIndex === 0 && previous && previous.archiveBatch) {
    // 允许从第 0 批重试（磁盘满、杀进程等），但必须清掉未完整保存的旧字节与索引。
    // 绝不能把 B1 的旧半批和 B2 的新半批拼成看似完整的任务。
    const originalsDir = path.join(dir, 'originals');
    if (fs.existsSync(originalsDir)) {
      for (const ent of fs.readdirSync(originalsDir, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        fs.unlinkSync(path.join(originalsDir, ent.name));
      }
    }
    previous = null;
  }
  fs.mkdirSync(path.join(dir, 'originals'), { recursive: true });

  // 主进程兜底容量校验（前端绕过也不能超限）：份数与累计字节。
  const MAX_TASK_FILES = 500;
  const MAX_TASK_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
  const fileCount = Array.isArray(manifest.files) ? manifest.files.length : 0;
  if (fileCount > MAX_TASK_FILES) {
    throw new Error('任务答题卡份数 ' + fileCount + ' 超过上限 ' + MAX_TASK_FILES + '，已拒绝归档');
  }
  // 同名重写在分批里等价于替换，不重复计容量；不同名的新文件累计计费。
  let incoming = 0;
  for (const item of (Array.isArray(payload.originals) ? payload.originals : [])) {
    const name = safeFileName(item && item.name, 'original');
    const target = path.join(dir, 'originals', name);
    const previous = fs.existsSync(target) ? fs.statSync(target).size : 0;
    incoming += Math.max(0, (item && item.bytes ? item.bytes.byteLength : 0) - previous);
  }
  const existingBytes = directorySize(path.join(dir, 'originals'));
  if (existingBytes + incoming > MAX_TASK_TOTAL_BYTES) {
    throw new Error('任务原图累计大小超过上限 2GB，已拒绝归档（请分批新建考试或调低图像质量）');
  }

  // 分批写入：索引跨批累积，批次连续性由 manifest.archiveBatch 保护。
  const isLastBatch = batchIndex === totalBatches - 1;

  // 读取既有索引（分批模式下前一批已写入）；从头重存必须同时重建索引。
  let originalIndex = [];
  if (batchIndex > 0) {
    const existing = safeReadJson(path.join(dir, 'manifest.json'), '任务档案');
    if (Array.isArray(existing.originalIndex)) originalIndex = existing.originalIndex;
  }
  const indexedNames = new Set(originalIndex.map((o) => o.name));

  // 磁盘只存字节，归属信息写进 manifest 的 originalIndex，供 loadTask 回填。
  for (const item of (Array.isArray(payload.originals) ? payload.originals : [])) {
    const name = safeFileName(item && item.name, 'original');
    const bytes = item && item.bytes;
    if (!bytes || !bytes.byteLength) continue;
    const target = path.join(dir, 'originals', name);
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, Buffer.from(bytes));
    fs.renameSync(tmp, target);
    if (!indexedNames.has(name)) {
      indexedNames.add(name);
      originalIndex.push({ name, ownerId: String((item && item.ownerId) || ''), role: (item && item.role) || 'file' });
    }
  }
  // 索引必须以实际落盘的文件名为准（safeFileName 可能改写名字），否则 loadTask 按磁盘名查不到。
  const finalManifest = Object.assign({}, manifest, {
    examName,
    updatedAt: Date.now(),
    originalIndex,
    archiveBatch: isLastBatch ? null : { nextIndex: batchIndex + 1, total: totalBatches }
  });
  if (isLastBatch) delete finalManifest.archiveBatch;
  atomicWriteJson(path.join(dir, 'manifest.json'), finalManifest);
  return { ok: true, taskId, dir, batchIndex, totalBatches, done: isLastBatch };
}

function updateTask(payload) {
  const manifest = payload && payload.manifest;
  if (!manifest || !manifest.id) throw new Error('任务档案缺少编号');
  const dir = findTaskDir(String(manifest.id));
  const manifestPath = path.join(dir, 'manifest.json');
  // 读取磁盘现状仅用于防误覆盖；档案损坏时保持旧行为，不让更新彻底不可用。
  let existing = null;
  try {
    if (fs.existsSync(manifestPath)) existing = safeReadJson(manifestPath, '任务档案');
  } catch (_) { existing = null; }
  const existingFiles = existing && Array.isArray(existing.files) ? existing.files : [];
  const existingIndex = existing && Array.isArray(existing.originalIndex) ? existing.originalIndex : [];
  const incomingFiles = Array.isArray(manifest.files) ? manifest.files : [];
  const incomingIndex = Array.isArray(manifest.originalIndex) ? manifest.originalIndex : [];
  // 最后一道保险：启动空壳态曾把 files/originalIndex 一并写成空数组。
  // 除非前端明确声明「这次就是要清空」（用户主动删到 0 份），否则拒绝覆盖非空档案。
  const allowEmpty = !!(payload && payload.intent === 'replace-empty');
  if (!allowEmpty && !incomingFiles.length && (existingFiles.length || existingIndex.length)) {
    throw new Error('拒绝用空快照覆盖已有任务档案（files/originalIndex 均为空）');
  }
  // 更新时前端若未带原图索引（或误带空索引），沿用磁盘已有的，避免恢复时丢失归属。
  let originalIndex = manifest.originalIndex;
  if (!Array.isArray(originalIndex) || (!originalIndex.length && existingIndex.length && !allowEmpty)) {
    originalIndex = existingIndex;
  }
  const finalManifest = Object.assign({}, manifest, {
    updatedAt: Date.now(),
    originalIndex: Array.isArray(originalIndex) ? originalIndex : []
  });
  // 分批归档的保护位必须留在盘上：前端快照里从来没有 archiveBatch（它从不读这个字段），
  // 整体覆盖会把它抹掉。之后从第 0 批重试时，saveTask 里「清掉未完整保存的旧字节」那一支
  // 就不会触发，新旧半批被拼成一份看似完整的档案，原图归属永久错乱（v1.7.7 审计 B2）。
  if (finalManifest.archiveBatch === undefined && existing && existing.archiveBatch) {
    finalManifest.archiveBatch = existing.archiveBatch;
  }
  atomicWriteJson(manifestPath, finalManifest);
  return { ok: true, taskId: manifest.id };
}

function loadTask(taskId) {
  const dir = findTaskDir(taskId);
  const manifest = safeReadJson(path.join(dir, 'manifest.json'), '任务档案');
  const index = new Map();
  (Array.isArray(manifest.originalIndex) ? manifest.originalIndex : []).forEach((o) => {
    if (o && o.name) index.set(String(o.name), o);
  });
  const originals = [];
  const originalsDir = path.join(dir, 'originals');
  if (fs.existsSync(originalsDir)) {
    for (const ent of fs.readdirSync(originalsDir, { withFileTypes: true })) {
      const name = ent.name;
      if (name.endsWith('.tmp')) continue;
      const p = path.join(originalsDir, name);
      // 用 lstat 且拒绝符号链接：statSync 会跟随链接，工作目录内若有恶意链接可越界读取。
      let st;
      try { st = fs.lstatSync(p); } catch (_) { continue; }
      if (!st.isFile()) continue;
      const buf = fs.readFileSync(p);
      const meta = index.get(name) || {};
      originals.push({
        name,
        ownerId: String(meta.ownerId || ''),
        role: meta.role || 'file',
        bytes: new Uint8Array(buf).buffer
      });
    }
  }
  return { ok: true, manifest, originals, dir };
}

async function cleanOriginals(taskId) {
  const dir = findTaskDir(taskId);
  const originalsDir = path.join(dir, 'originals');
  const manifestPath = path.join(dir, 'manifest.json');
  const originalManifest = safeReadJson(manifestPath, '任务档案');
  // 先落盘「已清理」标记再删原图：若先删后写，写盘失败会留下「原图已无、标记未写」的
  // 不一致状态，loadTask 会误以为原图还在。标记先写好，删除失败再回滚标记。
  const marked = Object.assign({}, originalManifest, {
    imagesCleaned: true,
    cleanedAt: Date.now(),
    files: (Array.isArray(originalManifest.files) ? originalManifest.files : []).map((f) =>
      f ? Object.assign({}, f, { originalCleaned: true }) : f)
  });
  atomicWriteJson(manifestPath, marked);

  let trashed = false;
  let fallbackPath = '';
  try {
    if (fs.existsSync(originalsDir)) {
      try {
        await shell.trashItem(originalsDir);
        trashed = true;
      } catch (_) {
        const root = assertRoot();
        const trashRoot = path.join(root, '.trash');
        fs.mkdirSync(trashRoot, { recursive: true });
        fallbackPath = path.join(trashRoot, `${taskId}-${Date.now()}`);
        try { fs.renameSync(originalsDir, fallbackPath); }
        catch (e) { throw new Error('清理原图失败：' + e.message); }
      }
    }
  } catch (e) {
    // 删除失败：回滚标记，保持「原图仍在、未清理」的一致状态。
    try { atomicWriteJson(manifestPath, originalManifest); } catch (_) {}
    throw e;
  }
  return { ok: true, trashed, fallbackPath };
}

function openFolder(taskId) {
  const root = assertRoot();
  const target = taskId ? findTaskDir(String(taskId)) : root;
  shell.openPath(target);
  return { ok: true, path: target };
}

/** 按显示名称（或规范化目录名）找出该考试下的全部任务。 */
function tasksInGroup(name) {
  const raw = String(name === undefined || name === null ? '' : name).trim();
  if (!raw) throw new Error('考试名称不能为空');
  const key = safeSegment(raw, '未命名考试');
  return listTasks().tasks.filter((t) => {
    const manifestName = String(t.examName || '');
    return manifestName === raw || safeSegment(manifestName, '未命名考试') === key;
  });
}

/** 整组改名：迁移磁盘目录并同步更新该组每个 manifest.examName。 */
function renameTaskGroup(input) {
  const from = String((input && input.from) || '').trim();
  const toRaw = String((input && input.to) || '').trim();
  const fromKey = safeSegment(from, '未命名考试');
  const toKey = safeSegment(toRaw, '未命名考试');
  if (!from || !toRaw) throw new Error('原名称和新名称都不能为空');
  if (fromKey === toKey) throw new Error('新旧名称规范化后相同，无需改名');
  const root = assertRoot();
  const tasks = tasksInGroup(from);
  if (!tasks.length) throw new Error('未找到该考试的归档任务');
  const targetGroup = path.join(root, toKey);
  fs.mkdirSync(targetGroup, { recursive: true });
  const moved = [];
  try {
    for (const t of tasks) {
      const dir = findTaskDir(t.id);
      const targetDir = path.join(targetGroup, String(t.id));
      if (fs.existsSync(targetDir)) throw new Error('目标考试下已存在同名任务，无法改名');
      const manifestPath = path.join(dir, 'manifest.json');
      const originalRaw = fs.readFileSync(manifestPath, 'utf8');
      const manifest = JSON.parse(originalRaw);
      fs.renameSync(dir, targetDir);
      moved.push({ fromDir: dir, toDir: targetDir, originalRaw });
      atomicWriteJson(path.join(targetDir, 'manifest.json'), Object.assign({}, manifest, {
        examName: toKey,
        updatedAt: Date.now()
      }));
    }
  } catch (e) {
    for (const item of moved.reverse()) {
      try { fs.writeFileSync(path.join(item.toDir, 'manifest.json'), item.originalRaw, 'utf8'); } catch (_) {}
      try { fs.renameSync(item.toDir, item.fromDir); } catch (_) {}
    }
    try { fs.rmdirSync(targetGroup); } catch (_) {}
    throw new Error('整组改名失败：' + e.message);
  }
  try { fs.rmdirSync(path.join(root, fromKey)); } catch (_) {}
  return { ok: true, from, to: toKey, renamed: tasks.length };
}

/** 新版可恢复删除保留在工作目录 .trash；旧客户端仍走系统回收站。 */
async function deleteTaskGroup(input) {
  const name = String((input && input.name) || input || '').trim();
  const tasks = tasksInGroup(name);
  if (!tasks.length) throw new Error('未找到该考试的归档任务');
  const root = assertRoot();
  const fallbackRoot = path.join(root, '.trash');
  const fallbackPaths = [];
  const failed = [];
  let trashed = 0;
  // 先解析出全部目标目录，任何一份找不到就整体中止，避免删了一半才发现路径有问题。
  const targets = tasks.map((t) => ({ id: t.id, dir: findTaskDir(t.id) }));
  for (const t of targets) {
    if (!fs.existsSync(t.dir)) throw new Error('删除失败：任务 ' + t.id + ' 的目录不存在');
  }
  for (const t of targets) {
    // 逐份独立处理：某份失败不影响其余继续删除；进入回收站的内容都可恢复。
    try {
      // 必须等到目录真正移入回收站再返回；否则渲染进程立刻扫盘仍能看到旧任务。
      if (input.recoverable) {
        fs.mkdirSync(fallbackRoot, { recursive: true });
        if (!fs.lstatSync(fallbackRoot).isDirectory()) throw Error('回收目录不是普通目录');
        fs.renameSync(t.dir, path.join(fallbackRoot, require('node:crypto').randomUUID()));
      } else {
        await shell.trashItem(t.dir);
      }
      trashed++;
    } catch (error) {
      if (input.recoverable) {
        failed.push({ id: t.id, message: error.message });
        continue;
      }
      try {
        fs.mkdirSync(fallbackRoot, { recursive: true });
        const fallback = path.join(fallbackRoot, safeSegment(name, 'exam') + '-' + String(t.id) + '-' + Date.now());
        fs.renameSync(t.dir, fallback);
        fallbackPaths.push(fallback);
      } catch (e) {
        failed.push({ id: t.id, message: e && e.message ? e.message : String(e) });
      }
    }
  }
  try { fs.rmdirSync(path.join(root, safeSegment(name, '未命名考试'))); } catch (_) {}
  const removed = targets.length - failed.length;
  return { ok: true, name, deleted: removed, total: targets.length, trashed, fallbackPaths, failed };
}

/** 移动单次导入任务到另一个考试组：迁移磁盘目录并同步 manifest.examName。 */
function moveTask(input) {
  const taskId = String((input && input.taskId) || '').trim();
  const toRaw = String((input && input.to) || '').trim();
  if (!taskId || !toRaw) throw new Error('任务编号和目标考试名称都不能为空');
  const root = assertRoot();
  const dir = findTaskDir(taskId);
  const fromDir = path.dirname(dir);
  const fromName = path.basename(fromDir);
  const toKey = safeSegment(toRaw, '未命名考试');
  const targetGroup = path.join(root, toKey);
  const targetDir = path.join(targetGroup, taskId);
  if (path.resolve(dir) === path.resolve(targetDir)) throw new Error('目标考试与当前考试相同，无需移动');
  fs.mkdirSync(targetGroup, { recursive: true });
  if (fs.existsSync(targetDir)) throw new Error('目标考试下已存在该任务，无法移动');
  const manifestPath = path.join(dir, 'manifest.json');
  let originalRaw = '';
  let manifest = null;
  // 解析必须在 try 内：档案损坏时也要走统一回滚，不能抛出裸异常。
  try {
    originalRaw = fs.readFileSync(manifestPath, 'utf8');
    manifest = JSON.parse(originalRaw);
    fs.renameSync(dir, targetDir);
    atomicWriteJson(path.join(targetDir, 'manifest.json'), Object.assign({}, manifest, {
      examName: toKey,
      updatedAt: Date.now()
    }));
  } catch (e) {
    // 回滚顺序：先把目录移回原位，再恢复 manifest 原文。
    // 旧代码反过来——先写 manifestPath（此时目录已在 targetDir，写入落空），
    // 再移回目录，结果目标组留下改名后的 manifest，源组却丢失任务。
    try { if (fs.existsSync(targetDir) && !fs.existsSync(dir)) fs.renameSync(targetDir, dir); } catch (_) {}
    try { if (originalRaw) atomicWriteJson(manifestPath, JSON.parse(originalRaw)); } catch (_) {}
    throw new Error('移动任务失败：' + e.message);
  }
  try { fs.rmdirSync(fromDir); } catch (_) {}
  return { ok: true, taskId, from: fromName, to: toKey };
}

/* ------------------------- 任务包导出 / 导入（1.2.3） ------------------------- */

/** 估算某任务导出包体积（供 UI 显示「约 X MB」），只读不写。 */
function estimatePackageSize(taskId, kind) {
  const dir = findTaskDir(taskId);
  if (!dir) return { ok: false, message: '未找到该任务的归档目录' };
  const manifestPath = path.join(dir, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) return { ok: false, message: '任务快照不存在' };
  let bytes = fs.statSync(manifestPath).size + 2048; // manifest + 元信息与 ZIP 头开销
  if (kind === 'full') {
    const origDir = path.join(dir, 'originals');
    if (fs.existsSync(origDir)) {
      for (const ent of fs.readdirSync(origDir, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        try { bytes += fs.statSync(path.join(origDir, ent.name)).size; } catch (_) { /* noop */ }
      }
    }
  }
  return { ok: true, bytes };
}

/** 打包导出单个任务。kind: lite | full。 */
async function exportPackage(input) {
  const taskId = String((input && input.taskId) || '');
  const kind = (input && input.kind) === 'full' ? 'full' : 'lite';
  const dir = findTaskDir(taskId);
  if (!dir) return { ok: false, message: '未找到该任务的归档目录' };
  const manifestPath = path.join(dir, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) return { ok: false, message: '任务快照不存在' };
  let manifest;
  try { manifest = safeReadJson(manifestPath, '任务档案'); }
  catch (e) { return { ok: false, message: '任务快照损坏：' + e.message }; }
  if (manifest && manifest.archiveBatch) {
    return { ok: false, message: '该任务尚未归档完成，请等全部批次保存后再打包' };
  }

  const meta = makePackageMeta({
    version: VERSION, taskId: manifest.id,
    examName: (input && input.examName) || manifest.examName || '',
    kind, createdAt: Date.now()
  });
  const entries = [
    { name: META_FILE, data: Buffer.from(JSON.stringify(meta, null, 2), 'utf8') },
    { name: MANIFEST_FILE, data: Buffer.from(sanitize(manifest), 'utf8') }
  ];
  if (kind === 'full') {
    const origDir = path.join(dir, 'originals');
    if (fs.existsSync(origDir)) {
      for (const ent of fs.readdirSync(origDir, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        const name = ent.name;
        if (name.endsWith('.tmp')) continue;
        const p = path.join(origDir, name);
        let st;
        try { st = fs.lstatSync(p); } catch (_) { continue; }
        if (!st.isFile()) continue; // 拒绝符号链接
        entries.push({ name: 'originals/' + name, data: fs.readFileSync(p) });
      }
    }
  }
  let zipBuf;
  try { zipBuf = buildZip(entries); }
  catch (e) { return { ok: false, message: '打包失败：' + (e && e.message ? e.message : String(e)) }; }

  const defaultName = '文砚判任务包-' + safeFileName(String(meta.examName || manifest.id), '任务') + '-' + (kind === 'full' ? '完整' : '精简') + '.zip';
  const saved = await dialog.showSaveDialog({
    title: '保存任务包',
    defaultPath: path.join(app.getPath('documents'), defaultName),
    filters: [{ name: '文砚判任务包 (*.zip)', extensions: ['zip'] }]
  });
  if (saved.canceled || !saved.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(saved.filePath, zipBuf);
    return { ok: true, path: saved.filePath, bytes: zipBuf.length, kind, version: VERSION };
  } catch (e) {
    return { ok: false, message: '写入任务包失败：' + (e && e.message ? e.message : String(e)) };
  }
}

/** 第一步：只读检查任务包（选文件 + 解包 + 校验），不写任何归档。返回 token 供第二步写入。 */
const pendingPackages = new Map(); // token → { entries, meta, manifest }
async function inspectPackage() {
  const picked = await dialog.showOpenDialog({
    title: '选择任务包',
    properties: ['openFile'],
    filters: [{ name: '文砚判任务包 (*.zip)', extensions: ['zip'] }]
  });
  if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { ok: false, canceled: true };
  const file = picked.filePaths[0];
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024 * 1024) {
      return { ok: false, message: '任务包文件超过 2GB 上限，已拒绝导入' };
    }
  } catch (e) {
    return { ok: false, message: '无法读取任务包文件：' + (e && e.message ? e.message : String(e)) };
  }
  let entries;
  try { entries = parseZip(fs.readFileSync(file)); }
  catch (e) { return { ok: false, message: '任务包解压失败：' + (e && e.message ? e.message : String(e)) }; }
  const check = validatePackage(entries, VERSION);
  if (!check.ok) return check;
  const token = 'pkg-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  pendingPackages.set(token, { entries, meta: check.meta, manifest: check.manifest });
  return {
    ok: true, token,
    taskId: String(check.manifest.id),
    examName: String(check.meta.examName || check.manifest.examName || ''),
    kind: check.meta.kind, version: check.meta.version
  };
}

/**
 * 第二步：把已检查的包写入归档。conflict: 'new'（默认，另存新 ID）| 'overwrite'（覆盖同 ID）。
 */
function importPackage(input) {
  const conflict = (input && input.conflict) === 'overwrite' ? 'overwrite' : 'new';
  const token = String((input && input.token) || '');
  const pending = pendingPackages.get(token);
  if (!pending) return { ok: false, message: '任务包检查已失效，请重新选择任务包' };
  const { entries, meta } = pending;
  pendingPackages.delete(token);

  const manifest = Object.assign({}, pending.manifest);
  const oldId = String(manifest.id);
  let taskId = oldId;
  if (conflict === 'new') {
    taskId = oldId + '-' + Date.now().toString(36);
    manifest.id = taskId;
  }
  manifest.importedFrom = { version: meta.version, kind: meta.kind, originalId: oldId, importedAt: Date.now() };
  manifest.packageKind = meta.kind;

  const originals = [];
  entries.forEach((buf, name) => {
    if (name.indexOf('originals/') !== 0 || name.endsWith('/') || buf.length === 0) return;
    const fileName = name.slice('originals/'.length);
    if (!fileName || fileName.indexOf('/') >= 0) return; // 只接受平铺文件名
    originals.push({ ownerId: '', role: 'file', name: fileName, bytes: new Uint8Array(buf).buffer });
  });
  if (meta.kind === 'full' && !originals.length) {
    // 完整包但无原图：拒绝，避免把一个伪装成完整包的空壳写进归档
    const hasOrig = Array.from(entries.keys()).some((n) => n.indexOf('originals/') === 0);
    if (!hasOrig) return { ok: false, message: '该包标记为完整包，但不含任何原图，已拒绝导入' };
  }

  // 复用 saveTask 的全部校验（2GB / 500 份 / 批次约定），不重写数据复现逻辑。
  const examName = String(meta.examName || manifest.examName || '未命名考试');
  try {
    const out = saveTask({ examName, manifest, originals, batchIndex: 0, totalBatches: 1 });
    if (!out || !out.ok) return { ok: false, message: (out && out.message) || '写入归档失败' };
    return { ok: true, taskId, examName: out.examName || examName, kind: meta.kind, version: meta.version, conflict };
  } catch (e) {
    return { ok: false, message: '导入失败：' + (e && e.message ? e.message : String(e)) };
  }
}

function register(authorize = () => true) {
  ipcMain.handle('wenyan-archive:recovery', (e, input) => {
    if (!authorize(e)) throw Error('无权访问归档');
    return recovery.handle(input);
  });
  ipcMain.handle('wenyan-archive:get-config', getConfig);
  ipcMain.handle('wenyan-archive:choose-root', chooseRoot);
  ipcMain.handle('wenyan-archive:set-root', (_e, root) => setRoot(root));
  ipcMain.handle('wenyan-archive:list-tasks', listTasks);
  ipcMain.handle('wenyan-archive:save-task', (_e, payload) => saveTask(payload));
  ipcMain.handle('wenyan-archive:update-task', (_e, payload) => updateTask(payload));
  ipcMain.handle('wenyan-archive:load-task', (_e, taskId) => loadTask(taskId));
  ipcMain.handle('wenyan-archive:clean-originals', (_e, taskId) => cleanOriginals(taskId));
  ipcMain.handle('wenyan-archive:rename-task-group', (_e, input) => renameTaskGroup(input));
  ipcMain.handle('wenyan-archive:delete-task-group', (_e, input) => deleteTaskGroup(input));
  ipcMain.handle('wenyan-archive:move-task', (_e, input) => moveTask(input));
  ipcMain.handle('wenyan-archive:open-folder', (_e, taskId) => openFolder(taskId));
  ipcMain.handle('wenyan-archive:estimate-package', (_e, input) => estimatePackageSize(input && input.taskId, input && input.kind));
  ipcMain.handle('wenyan-archive:export-package', (_e, input) => exportPackage(input));
  ipcMain.handle('wenyan-archive:inspect-package', () => inspectPackage());
  ipcMain.handle('wenyan-archive:import-package', (_e, input) => importPackage(input));
}

module.exports = {
  register, safeSegment, safeFileName, atomicWriteJson,
  // 任务包函数导出供端到端测试调用（主进程 IPC 仍走 register 注册）
  exportPackage, inspectPackage, importPackage, estimatePackageSize,
  saveTask, loadTask, listTasks
};
