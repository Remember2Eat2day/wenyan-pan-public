'use strict';
// 每个任务自带日志，移动、改名、回收时一起走。只给完整批次建版本，JSON 始终可独立使用。
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (_) { /* Node 18/20 */ }

const digest = value => createHash('sha256').update(value).digest('hex');
const sensitive = /^(api[_-]?key|authorization|access[_-]?token|password|sealedKeys|secret)$/i;
const sanitize = data => JSON.stringify(data, (key, value) => {
  if (sensitive.test(key)) return undefined;
  if (/^(baseUrl|endpoint)$/i.test(key) && typeof value === 'string') {
    return value.split(/[?#]/)[0].replace(/^(https?:\/\/)[^/]*@/i, '$1');
  }
  return value;
});
const exists = fs.existsSync;
function regular(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('文件异常或为链接');
  return file;
}
function folder(dir) {
  if (!fs.lstatSync(dir).isDirectory()) throw Error('目录异常或为链接');
  return dir;
}
function entries(dir) {
  return exists(dir) ? fs.readdirSync(folder(dir), { withFileTypes: true })
    .filter(e => e.isDirectory()).map(e => path.join(dir, e.name)) : [];
}
function read(file) {
  return JSON.parse(fs.readFileSync(regular(file), 'utf8'));
}
function put(file, content) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, file);
}
function withDb(dir, write, fn) {
  const name = path.join(dir, 'history.sqlite');
  if (exists(name)) regular(name);
  for (const suffix of ['-wal', '-journal', '-shm']) if (exists(name + suffix)) regular(name + suffix);
  const db = new DatabaseSync(name, { readOnly: !write });
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    if (!write) return fn(db);
    db.exec('BEGIN IMMEDIATE;' +
      'CREATE TABLE IF NOT EXISTS revisions (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, hash TEXT, body BLOB);' +
      'CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, exam TEXT, updated INTEGER, seq INTEGER);' +
      'CREATE TABLE IF NOT EXISTS grades (file_id TEXT, result TEXT, history TEXT);');
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } finally { db.close(); }
}

function checkpoint(dir, data, keep) {
  if (data.archiveBatch) return;
  const body = gzipSync(sanitize(data), { level: 1 });
  const hash = digest(body);
  if (DatabaseSync) {
    try {
      withDb(dir, true, db => {
        const at = Number(data.updatedAt) || Date.now();
        const seq = db.prepare('INSERT INTO revisions(at,hash,body) VALUES(?,?,?)').run(at, hash, body).lastInsertRowid;
        db.exec('DELETE FROM tasks; DELETE FROM grades;');
        db.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run(String(data.id), String(data.examName || ''), at, seq);
        const insert = db.prepare('INSERT INTO grades VALUES(?,?,?)');
        for (const f of data.files || []) {
          if (f && (f.result || f.revisions)) insert.run(String(f.id), sanitize(f.result || null), sanitize(f.revisions || []));
        }
        db.prepare('DELETE FROM revisions WHERE seq <= ?').run(seq - keep);
      });
      return;
    } catch (_) { /* 数据库损坏时保留现场 */ }
  }
  put(path.join(dir, 'history.json'), JSON.stringify({ hash, body: body.toString('base64') }));
}

function decode(row) {
  if (!row || digest(row.body) !== row.hash) throw Error('快照校验未通过');
  return JSON.parse(gunzipSync(row.body, { maxOutputLength: 256 * 1024 * 1024 }).toString());
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(regular(file))) hash.update(chunk);
  return hash.digest('hex');
}

// 只复制固定的清单与平铺原图，禁止通过目录链接、任务包文件名或 IPC 指定任意路径。
async function copyTask(source, target, data, backup, expected) {
  const tmp = path.join(path.dirname(target), '.partial-' + randomUUID());
  fs.mkdirSync(tmp, { mode: 0o700 });
  const hashes = {};
  try {
    const originals = path.join(source, 'originals');
    const output = path.join(tmp, 'originals');
    fs.mkdirSync(output);
    const files = !data.imagesCleaned && exists(originals) ? fs.readdirSync(folder(originals), { withFileTypes: true }) : [];
    let total = 0;
    for (const e of files) {
      if (e.name.endsWith('.tmp')) continue;
      const from = regular(path.join(originals, e.name));
      total += fs.statSync(from).size;
      if (total > 2 * 1024 ** 3) throw Error('原图超过 2GB');
      const to = path.join(output, e.name);
      await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
      hashes['originals/' + e.name] = await hashFile(to);
    }
    if (!data.imagesCleaned && (data.originalIndex || []).some(o => !hashes['originals/' + o.name])) {
      if (expected || backup || files.length) throw Error('原图缺失，校验未通过');
      // 用户曾清理原图，历史版本仍能恢复成绩；勿标成可继续阅卷。
      data.imagesCleaned = true;
      data.cleanedAt = Date.now();
      data.files = data.files.map(f => f && ({ ...f, originalCleaned: true }));
    }
    if (expected) {
      if (Object.keys(expected.files).length !== Object.keys(hashes).length ||
          Object.keys(hashes).some(key => expected.files[key] !== hashes[key])) throw Error('备份原图校验未通过');
    }
    const content = sanitize(data);
    put(path.join(tmp, 'manifest.json'), content);
    if (backup) put(path.join(tmp, 'checksums.json'), JSON.stringify({ manifest: digest(content), files: hashes }));
    if (exists(target)) throw Error('目标已存在，未覆盖');
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

function createRecovery({ assertRoot, findTaskDir, safeSegment, dialog, configPath }) {
  const tokens = new Map();
  const config = () => path.join(path.dirname(configPath()), 'recovery.json');
  function prefs() {
    try { return read(config())[digest(assertRoot())] || {}; } catch (_) { return {}; }
  }
  function keep() { return [3, 10, 30].includes(prefs().keep) ? prefs().keep : 10; }
  const backupRoot = () => path.join(prefs().destination || assertRoot(), '.wenyan-backups');
  function record(dir, data) {
    try { checkpoint(folder(dir), data, keep()); }
    catch (_) { console.warn('未能写入历史版本，已保留 JSON 归档'); }
  }
  function scan() {
    const root = assertRoot();
    const warnings = [], items = [], tasks = [];
    tokens.clear();
    function add(dir, kind, data, at, load) {
      const token = randomUUID();
      items.push({ token, kind, id: data.id, examName: data.examName, at });
      tokens.set(token, { root, dir, kind, load });
    }
    function inspect(dir, kind) {
      const manifest = path.join(dir, 'manifest.json');
      const dbPath = path.join(dir, 'history.sqlite');
      const fallback = path.join(dir, 'history.json');
      if (![manifest, dbPath, fallback].some(exists)) return;
      const label = path.basename(dir);
      let data = { id: label, examName: path.basename(path.dirname(dir)) };
      try {
        const raw = read(manifest);
        if (!raw.id || !Array.isArray(raw.files) || raw.archiveBatch) throw Error();
        data = raw;
        if (kind) {
          add(dir, kind, raw, fs.statSync(dir).mtimeMs, () => read(manifest));
          return;
        }
        tasks.push({ id: raw.id, examName: raw.examName });
      } catch (_) { warnings.push(label + ' 清单缺失、损坏或分批未完成'); }
      const meta = { id: data.id, examName: data.examName };
      if (!exists(fallback) && !exists(dbPath)) warnings.push(label + ' 暂无历史，下一次完整保存时建立');
      if (DatabaseSync && exists(dbPath)) {
        try {
          withDb(dir, false, db => {
            if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') throw Error();
            for (const row of db.prepare('SELECT seq,at,hash FROM revisions ORDER BY seq DESC LIMIT 30').all()) {
              add(dir, 'revision', meta, row.at, () => withDb(dir, false, db2 =>
                decode(db2.prepare('SELECT body,hash FROM revisions WHERE seq=? AND hash=?').get(row.seq, row.hash))));
            }
          });
        } catch (_) { warnings.push(label + ' SQLite 校验失败，保留原库'); }
      }
      if (exists(fallback)) {
        try {
          const load = () => {
            const row = read(fallback);
            return decode({ ...row, body: Buffer.from(row.body, 'base64') });
          };
          const current = load();
          add(dir, 'revision', current, current.updatedAt, load);
          if (DatabaseSync) warnings.push(label + ' 包含备用 JSON 快照');
        } catch (_) { warnings.push(label + ' 备用快照校验失败'); }
      }
    }
    for (const group of entries(root)) {
      if (path.basename(group).startsWith('.')) continue;
      for (const dir of entries(group)) if (!path.basename(dir).startsWith('.')) inspect(dir);
    }
    try {
      for (const dir of entries(path.join(root, '.trash'))) inspect(dir, 'trash');
    } catch (_) { warnings.push('无法读取回收目录'); }
    try {
      for (const dir of entries(backupRoot())) if (!path.basename(dir).startsWith('.')) inspect(dir, 'backup');
    } catch (_) { warnings.push('无法读取备份目录'); }
    items.sort((a,b) => b.at - a.at);
    return { sqlite: !!DatabaseSync, warnings, items, tasks, destination: backupRoot(), keep: keep() };
  }
  async function handle(input) {
    const root = assertRoot();
    switch (input.action) {
      case 'scan': return scan();
      case 'configure': {
        const all = exists(config()) ? read(config()) : {};
        const value = prefs();
        if (input.choose) {
          const pick = await dialog.showOpenDialog({ title: '选择备份位置（含成绩和原图）', properties: ['openDirectory', 'createDirectory'] });
          if (pick.canceled) return { canceled: true };
          value.destination = pick.filePaths[0];
        }
        if ([3,10,30].includes(input.keep)) value.keep = input.keep;
        all[digest(root)] = value;
        put(config(), JSON.stringify(all));
        return { ok: true };
      }
      case 'backup': {
        const dir = folder(findTaskDir(input.id));
        const data = read(path.join(dir, 'manifest.json'));
        if (data.archiveBatch) throw Error('分批未完成');
        const base = backupRoot();
        fs.mkdirSync(base, { recursive: true });
        const target = path.join(folder(base), randomUUID());
        await copyTask(dir, target, data, true);
        return { ok: true, dir: target };
      }
      case 'restore': {
        const source = tokens.get(input.token);
        if (!source || source.root !== root) throw Error('恢复记录失效，请刷新');
        const dir = folder(source.dir);
        folder(path.dirname(dir));
        const data = source.load();
        if (!data.id || !Array.isArray(data.files) || data.archiveBatch || data.files.length > 500) throw Error('清单校验失败');
        let expected;
        if (source.kind === 'backup') {
          expected = read(path.join(dir, 'checksums.json'));
          if (expected.manifest !== digest(sanitize(data))) throw Error('备份清单校验失败');
        }
        const oldId = data.id;
        data.id = 'T_' + randomUUID();
        if (data.runResume?.taskId === oldId) data.runResume.taskId = data.id;
        data.createdAt = data.updatedAt = Date.now();
        data.examName = '恢复-' + safeSegment(data.examName, '考试').slice(0, 72);
        const group = path.join(root, data.examName);
        fs.mkdirSync(group, { recursive: true });
        const target = path.join(folder(group), data.id);
        await copyTask(dir, target, data, false, expected);
        record(target, data);
        return { ok: true, id: data.id, imagesCleaned: !!data.imagesCleaned };
      }
      default: throw Error('未知恢复操作');
    }
  }
  return { handle, record };
}
module.exports = { createRecovery, sanitize };
