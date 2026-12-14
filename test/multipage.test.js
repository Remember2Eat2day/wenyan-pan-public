'use strict';

/**
 * 多页底稿联动（2.2.2）：
 *   修复「各界面底图永远第一页」——机读舞台按页渲染、题号识别弹窗跨页框选、
 *   进入标注/机读页签时底稿跟随正在查看的那一份那一页。
 * 纯状态/纯函数断言在无头沙箱完成；DOM 结构断言在 contract.test.js。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadApp } = require('./app-sandbox');

function freshApp(files) {
  const { app } = loadApp();
  const state = vm.runInContext('state', app);
  state.files = files;
  state.activeFileId = files.length ? files[0].id : null;
  state.omr.groupId = null; state.omr.page = 1; state.omr.mode = 'bubble';
  state.annotate.groupId = null; state.annotate.page = 1;
  return { app, state };
}
const twoPage = () => ([
  { id: 'pg1', name: 'a1.png', size: 9, dataUrl: 'data:image/png;base64,AA==', status: 'pending', result: null, logs: [] },
  { id: 'pg2', name: 'a2.png', size: 9, dataUrl: 'data:image/png;base64,BB==', continuation: true, status: 'pending', result: null, logs: [] }
]);

test('omrStagePage / omrStageFile 按 state.omr.page 取页并夹紧', () => {
  const { app, state } = freshApp(twoPage());
  state.omr.groupId = 'pg1';
  assert.equal(app.omrStagePage(), 1);
  assert.equal(app.omrStageFile().id, 'pg1');
  state.omr.page = 2;
  assert.equal(app.omrStagePage(), 2);
  assert.equal(app.omrStageFile().id, 'pg2');
  state.omr.page = 99;          // 越界钳回最后一页
  assert.equal(app.omrStagePage(), 2);
  state.omr.page = 0;           // 非法值归 1
  assert.equal(app.omrStagePage(), 1);
});

test('normalizeOmrRegions 保留 page 字段（旧档缺省 1）', () => {
  const { app } = freshApp([]);
  const out = app.normalizeOmrRegions([
    { id: 'r1', x: 0.1, y: 0.1, w: 0.5, h: 0.2, page: 2, questionCount: 5 },
    { id: 'r2', x: 0.1, y: 0.5, w: 0.5, h: 0.2, questionCount: 5 }
  ], null, null);
  assert.equal(out[0].page, 2);
  assert.equal(out[1].page, 1);
});

test('进入机读页签：底稿与页码跟随正在查看的那一页', () => {
  const { app, state } = freshApp(twoPage());
  state.activeFileId = 'pg2';
  app.syncOmrToActiveSheet();
  assert.equal(state.omr.groupId, 'pg1', '组 id＝首页文件 id');
  assert.equal(state.omr.page, 2, '舞台应停在被查看的第 2 页');
});

test('进入标注页签：底稿跟随当前份；同份内不抢老师选的页', () => {
  const { app, state } = freshApp(twoPage());
  state.activeFileId = 'pg2';
  app.syncAnnoToActiveSheet();
  assert.equal(state.annotate.groupId, 'pg1');
  assert.equal(state.annotate.page, 2);
  // 同一份内老师手动切到第 1 页后再进页签：页码保留，只在越界时夹紧
  state.annotate.page = 1;
  app.syncAnnoToActiveSheet();
  assert.equal(state.annotate.page, 1);
  state.annotate.page = 9;
  app.syncAnnoToActiveSheet();
  assert.equal(state.annotate.page, 2, '越界夹紧到最后一页');
});

test('题号弹窗 qidSheetFile 按页取文件，组丢失时兜底当前文件', () => {
  const { app, state } = freshApp(twoPage());
  vm.runInContext('qidDetectState.sheetId="pg1"; qidDetectState.file=state.files[0]; qidDetectState.pageCount=2', app);
  assert.equal(app.qidSheetFile(2).id, 'pg2');
  assert.equal(app.qidSheetFile(1).id, 'pg1');
  vm.runInContext('qidDetectState.sheetId="nope"', app);
  assert.equal(app.qidSheetFile(1).id, 'pg1', '组找不到时兜底当前底图，不崩');
});

test('单页卡一切照旧：page 恒 1，同步不误伤', () => {
  const { app, state } = freshApp([{ id: 'only', name: 'a.png', size: 9, dataUrl: 'data:image/png;base64,AA==', status: 'pending', result: null, logs: [] }]);
  state.activeFileId = 'only';
  app.syncOmrToActiveSheet();
  app.syncAnnoToActiveSheet();
  assert.equal(app.omrStagePage(), 1);
  assert.equal(state.annotate.page, 1);
  assert.equal(state.omr.groupId, 'only');
});
