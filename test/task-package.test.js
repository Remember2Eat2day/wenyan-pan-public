'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/task-package.js');

const meta = (v, kind) => Buffer.from(JSON.stringify(P.makePackageMeta({
  version: v || '1.2.3', taskId: 'T1', examName: '22', kind: kind || 'lite', createdAt: 1000
})));
const m = new Map([[P.META_FILE, meta()], [P.MANIFEST_FILE, Buffer.from('{"id":"T1"}')]]);

test('版本比较', () => {
  assert.equal(P.compareVersions('1.2.3', '1.2.2'), 1);
  assert.equal(P.compareVersions('1.2.2', '1.2.3'), -1);
  assert.equal(P.compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(P.compareVersions('1.10.0', '1.9.9'), 1);
});

test('合法包通过', () => {
  const r = P.validatePackage(m, '1.2.3');
  assert.equal(r.ok, true);
  assert.equal(r.meta.taskId, 'T1');
  assert.equal(r.manifest.id, 'T1');
});

test('缺元信息/快照被拒', () => {
  assert.match(P.validatePackage(new Map([[P.MANIFEST_FILE, m.get(P.MANIFEST_FILE)]]), '1.2.3').reason, /缺少包信息/);
  assert.match(P.validatePackage(new Map([[P.META_FILE, m.get(P.META_FILE)]]), '1.2.3').reason, /缺少任务快照/);
});

test('高版本包明确拒绝', () => {
  const r = P.validatePackage(new Map([[P.META_FILE, meta('9.9.9')], [P.MANIFEST_FILE, m.get(P.MANIFEST_FILE)]]), '1.2.3');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'PACKAGE_NEWER');
  assert.equal(r.version, '9.9.9');
});

test('非法格式标识/未知类型被拒', () => {
  const bad = new Map([[P.META_FILE, Buffer.from('{"format":"other","version":"1"}')], [P.MANIFEST_FILE, m.get(P.MANIFEST_FILE)]]);
  assert.match(P.validatePackage(bad, '1.2.3').reason, /不是文砚判任务包/);
  const weird = Buffer.from(JSON.stringify({ format: 'wenyan-task-package', version: '1.2.3', kind: 'weird' }));
  assert.match(P.validatePackage(new Map([[P.META_FILE, weird], [P.MANIFEST_FILE, m.get(P.MANIFEST_FILE)]]), '1.2.3').reason, /未知的包类型/);
});
