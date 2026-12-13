'use strict';

/**
 * saveTaskBatched 直接回归测试：node test/task-archive-batch.test.js
 * 覆盖非空单批、真实多批、空描述符，以及失败时不能伪报成功。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'task-archive.js'), 'utf8');

function loadTaskArchive(api) {
  const sandbox = {
    window: { WenyanArchive: api }, setTimeout, Uint8Array, ArrayBuffer,
    Promise, JSON, Date, Map, Set
  };
  vm.runInNewContext(source, sandbox, { filename: 'task-archive.js' });
  return sandbox.window.TaskArchive;
}

function fakeFile(name, bytes) {
  return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

function recordApi() {
  const calls = [];
  const responses = [];
  return {
    calls,
    responses,
    async saveTask(p) {
      calls.push(p);
      const out = { ok: true, taskId: p.manifest.id, done: p.batchIndex === p.totalBatches - 1 };
      responses.push(out);
      return out;
    }
  };
}

function manifest(id, count) {
  return { id, examName: '分批测试', files: Array.from({ length: count }, (_, i) => ({ id: 'P' + i })) };
}

// 断言计数由包装器给出，不写死数字：以前只 print 一句「通过：…均正常」的散文，
// 门禁按「零断言即不通过」判定就会把它读成假绿灯，而正则又抓不到数量。
let passed = 0;
function eq(actual, expected, msg) { passed++; assert.strictEqual(actual, expected, msg); }
function deepEq(actual, expected, msg) { passed++; assert.deepStrictEqual(actual, expected, msg); }
function rejects(fn, re, msg) { passed++; return assert.rejects(fn, re, msg); }

(async () => {
  let TA = loadTaskArchive(recordApi());
  let r = await TA.saveTaskBatched(recordApi(), {
    examName: '分批测试', manifest: manifest('T1', 1),
    originals: [{ ownerId: 'P1', role: 'file', name: 'P1.jpg', bytes: new Uint8Array([1, 2, 3]).buffer }]
  });
  eq(r.done, true, '非空单批也必须返回 done');

  const api2 = recordApi();
  TA = loadTaskArchive(api2);
  await TA.saveTaskBatched(api2, { examName: '分批测试', manifest: manifest('T2', 0), descriptors: [] });
  eq(api2.calls.length, 1, '空任务仍须保存一次 manifest');
  eq(api2.calls[0].originals.length, 0, '空任务不应带原图');
  eq(api2.calls[0].totalBatches, 1);

  const api3 = recordApi();
  TA = loadTaskArchive(api3);
  const bytes5m = new Uint8Array(5 * 1024 * 1024);
  await TA.saveTaskBatched(api3, {
    examName: '分批测试', manifest: manifest('T3', 3), batchBytes: 6 * 1024 * 1024,
    descriptors: [
      { ownerId: 'P1', role: 'file', name: 'P1.jpg', file: fakeFile('P1.jpg', bytes5m), size: bytes5m.length },
      { ownerId: 'P2', role: 'file', name: 'P2.jpg', file: fakeFile('P2.jpg', bytes5m), size: bytes5m.length },
      { ownerId: 'P3', role: 'file', name: 'P3.jpg', file: fakeFile('P3.jpg', bytes5m), size: bytes5m.length }
    ]
  });
  eq(api3.calls.length, 3, '三份 5MB 文件按 6MB 阈值应分三批');
  deepEq(api3.calls.map((c) => c.batchIndex), [0, 1, 2]);
  eq(api3.responses[2].done, true, '最后一批必须标记完成');

  const api4 = {
    calls: [],
    async saveTask(p) {
      this.calls.push(p);
      return { ok: false, message: '磁盘已满' };
    }
  };
  TA = loadTaskArchive(api4);
  await rejects(() => TA.saveTaskBatched(api4, {
    examName: '分批测试', manifest: manifest('T4', 1),
    originals: [{ ownerId: 'P1', role: 'file', name: 'P1.jpg', bytes: new Uint8Array([1]).buffer }]
  }), /磁盘已满/, '写入失败必须抛出，上层才能保留 _pendingOriginals');

  console.log('\n通过 ' + passed + ' 项，失败 0 项：saveTaskBatched 单批 / 多批 / 空任务 / 失败保留均正常');
})().catch((e) => { console.error(e); process.exit(1); });
