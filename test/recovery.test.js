'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wy-recovery-'));
const root = path.join(tmp, 'data');
const handlers = {};
const prev = Module._load;
try {
  Module._load = function (id, ...args) {
    if (id === 'electron') return {
      app: { getPath: () => tmp },
      ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }
    };
    return prev.call(this, id, ...args);
  };
  require('../electron/archive').register();
} finally { Module._load = prev; }
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const call = (action, data) => handlers['wenyan-archive:' + action]({}, data);
const recovery = (action, data) => call('recovery', { action, ...data });
const make = (id, score) => ({ id, runResume:{taskId:id,status:'paused'}, examName: '模拟考', apiKey: 'secret', files: [
  { id: 's1', result: { results: [{ qid: '2', score }] }, revisions: [{ kind: 'teacher' }] }
] });
function save(id) {
  call('set-root', root);
  return call('save-task', { examName: '模拟考', manifest: make(id, 4),
    originals: [{ name: 's.png', ownerId: 's1', bytes: Buffer.from('fake image') }] }).dir;
}

test('损坏 JSON 可从日志恢复，原档不被改写，密钥不入档', async () => {
  const dir = save('task1');
  const file = path.join(dir, 'manifest.json');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('secret'));
  call('update-task', { manifest: make('task1', 9) });
  fs.writeFileSync(file, '{');
  const scan = await recovery('scan');
  assert.ok(scan.warnings.length);
  const revision = scan.items.find(i => i.kind === 'revision');
  const restored = await recovery('restore', { token: revision.token });
  assert.notEqual(restored.id, 'task1');
  const loaded = call('load-task', restored.id);
  assert.equal(loaded.manifest.runResume.taskId, restored.id);
  assert.equal(loaded.manifest.files[0].result.results[0].score, 9);
  assert.equal(loaded.originals[0].ownerId, 's1');
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
  if (scan.sqlite) {
    const db = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'history.sqlite'));
    try {
      assert.equal(db.prepare('SELECT count(*) n FROM revisions').get().n, 2);
      assert.equal(db.prepare('SELECT count(*) n FROM grades').get().n, 1);
    } finally { db.close(); }
  }
});

test('手动备份校验、删除恢复、拒绝任意路径和过期凭证', async () => {
  save('task2');
  const backup = await recovery('backup', { id: 'task2' });
  assert.ok(backup.ok);
  await call('delete-task-group', { name: '模拟考', recoverable: true });
  const scan = await recovery('scan');
  const deleted = scan.items.find(i => i.kind === 'trash' && i.id === 'task2');
  const restored = await recovery('restore', { token: deleted.token });
  assert.equal(call('load-task', restored.id).originals.length, 1);
  await assert.rejects(async () => recovery('restore', { token: '../../file' }), /失效/);
  const item = scan.items.find(i => i.kind === 'backup' && i.id === 'task2');
  fs.writeFileSync(path.join(backup.dir, 'originals', 's.png'), 'broken');
  await assert.rejects(async () => recovery('restore', { token: item.token }), /校验/);
});

test('SQLite 损坏不阻断 JSON 更新，并提供可用的 JSON 快照', async () => {
  const dir = save('task3');
  fs.writeFileSync(path.join(dir, 'history.sqlite'), 'broken sqlite');
  call('update-task', { manifest: make('task3', 7) });
  const scan = await recovery('scan');
  assert.equal(call('load-task', 'task3').manifest.files[0].result.results[0].score, 7);
  assert.ok(scan.items.some(i => i.kind === 'revision' && i.id === 'task3'));
});

test('密钥加密往返，系统加密不可用时不降级写明文', () => {
  const bridge = {
    seal: value => Buffer.from(value).toString('base64'),
    open: value => Buffer.from(value, 'base64').toString()
  };
  const window = { WenyanVault: bridge };
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/recovery.js'), 'utf8'), {
    window, document: { addEventListener() {} }, LS_KEY: 'cfg', CHANNEL_PROFILES_KEY: 'profiles',
    localStorage: { getItem() { return null; } }
  });
  const hooks = window.WenyanRecovery;
  const input = { rememberKey: true, apiKey: 'secret', recognition: { apiKey: 'secret2' } };
  const packed = hooks.pack(input);
  assert.ok(!JSON.stringify(packed).includes('secret'));
  assert.equal(hooks.unpack(packed).recognition.apiKey, 'secret2');
  assert.equal(hooks.unpack(packed).apiKey, 'secret');
  assert.equal(hooks.pack({ ...input, rememberKey: false }).apiKey, '');
  const unavailable = {...packed, sealedKeys:'unreadable'};
  assert.equal(hooks.pack(hooks.unpack(unavailable)).sealedKeys,'unreadable');
  bridge.seal = () => null;
  assert.ok(!JSON.stringify(hooks.pack({ ...input, apiKey: 'secret3' })).includes('secret'));
});

test('按工作目录保留版本，历史记录上限生效，清理原图后可恢复成绩', async () => {
  const dir = save('task4');
  await recovery('configure', { keep: 3 });
  for (let score = 1; score <= 4; score++) {
    call('update-task', { manifest: make('task4', score) });
  }
  fs.renameSync(path.join(dir, 'originals'), path.join(dir, 'cleaned'));
  const scan = await recovery('scan');
  assert.equal(scan.keep, 3);
  const versions = scan.items.filter(i => i.id === 'task4' && i.kind === 'revision');
  assert.equal(versions.length, scan.sqlite ? 3 : 1);
  const restored = await recovery('restore', { token: versions[0].token });
  assert.equal(restored.imagesCleaned, true);
  assert.equal(call('load-task', restored.id).manifest.files[0].result.results[0].score, 4);
  call('set-root', path.join(tmp, 'other'));
  assert.equal((await recovery('scan')).keep, 10);
  await assert.rejects(() => recovery('restore', { token: versions[0].token }), /失效/);
});

test('旧设置及存档启动迁移，内存仍能还原记住的密钥', () => {
  const channel = { rememberKey: true, apiKey: 'secret', recognition: { apiKey: 'secret2' } };
  const kv = new Map([['cfg', JSON.stringify({ channel })], ['p', JSON.stringify([{ channel }])]]);
  const window = { WenyanVault: {
    seal: value => Buffer.from(value).toString('base64'),
    open: data => Buffer.from(data, 'base64').toString()
  } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/recovery.js'), 'utf8'), {
    window, LS_KEY: 'cfg', CHANNEL_PROFILES_KEY: 'p',
    localStorage: { getItem: key => kv.get(key), setItem: (key, value) => kv.set(key, value) },
    document: { addEventListener: (_, fn) => fn(), getElementById() {} }
  });
  for (const raw of kv.values()) assert.ok(!raw.includes('secret'));
  assert.equal(window.WenyanRecovery.unpack(JSON.parse(kv.get('cfg')).channel).apiKey, 'secret');
  assert.equal(window.WenyanRecovery.profiles(JSON.parse(kv.get('p')), 'unpack')[0].channel.recognition.apiKey, 'secret2');
});
