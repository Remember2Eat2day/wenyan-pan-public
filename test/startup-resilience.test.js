'use strict';

/**
 * 启动期容错回归（E1）：node test/startup-resilience.test.js
 *
 * 护的是三件事：
 *   ① 事件绑定不再排在所有渲染之后——任一阶段崩掉也不能让「界面完整但按钮全失灵」；
 *   ② 单个启动阶段抛错被隔离，后续阶段照跑；
 *   ③ 未捕获异常有显式出口（window error / unhandledrejection → toast），桌面版没 devtools 也能看见。
 *
 * 假 DOM 由 test/app-sandbox.js 提供，全程不开浏览器。
 */

const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./app-sandbox');

test('app.js 能在无浏览器环境加载，并注册全局异常出口', () => {
  const { app, listeners } = loadApp();
  assert.strictEqual(typeof app.init, 'function', 'init 应可调用');
  assert.ok((listeners.error || []).length >= 1, '未注册 window error 监听');
  assert.ok((listeners.unhandledrejection || []).length >= 1, '未注册 unhandledrejection 监听');
});

test('启动全部阶段正常时不弹错误提示', async () => {
  const { app, toasts } = loadApp();
  app.initArchive = async () => {};
  app.maybeOfferResumeSession = async () => {};
  await app.init();
  assert.deepStrictEqual(toasts.filter((t) => t.kind === 'err'), [], '干净启动不应有 err 提示：' + JSON.stringify(toasts));
});

test('渲染阶段抛错：事件绑定已先完成，init 不崩，且错误被显式提示', async () => {
  const { app, toasts } = loadApp();
  let bound = 0;
  app.bindEvents = () => { bound++; };
  app.renderScores = () => { throw new Error('渲染分数崩了'); };
  app.initArchive = async () => {};
  app.maybeOfferResumeSession = async () => {};
  await app.init();
  assert.strictEqual(bound, 1, 'bindEvents 必须被调用过一次');
  const err = toasts.find((t) => t.kind === 'err' && t.msg.indexOf('渲染分数崩了') >= 0);
  assert.ok(err, '渲染阶段异常要能在界面上看到：' + JSON.stringify(toasts));
  assert.ok(err.msg.indexOf('首屏渲染') >= 0, '提示应带上阶段名：' + err.msg);
});

test('读取设置抛错：后续阶段（含事件绑定）照跑', async () => {
  const { app, toasts } = loadApp();
  const ran = [];
  app.loadSettings = () => { ran.push('settings'); throw new Error('设置读不到'); };
  app.bindEvents = () => { ran.push('bind'); };
  app.bindStatsSettings = () => { ran.push('statsBind'); };
  app.maybeShowQuickGate = () => { ran.push('gate'); };
  app.initArchive = async () => {};
  app.maybeOfferResumeSession = async () => {};
  await app.init();
  assert.ok(ran.indexOf('bind') > ran.indexOf('settings'), '事件绑定必须在设置阶段之后仍然执行：' + ran.join(','));
  assert.ok(ran.indexOf('statsBind') >= 0, '后面的绑定阶段不该被牵连：' + ran.join(','));
  assert.ok(ran.indexOf('gate') >= 0, '最后的首屏入口阶段不该被牵连：' + ran.join(','));
  assert.ok(toasts.some((t) => t.kind === 'err' && t.msg.indexOf('设置读不到') >= 0), '设置阶段异常要有提示');
});

test('bindEvents 自身抛错也只影响它自己，并给出提示', async () => {
  const { app, toasts } = loadApp();
  let laterRan = false;
  app.bindEvents = () => { throw new Error('绑定崩了'); };
  app.bindStatsSettings = () => { laterRan = true; };
  app.initArchive = async () => {};
  app.maybeOfferResumeSession = async () => {};
  await app.init();
  assert.strictEqual(laterRan, true, 'bindEvents 崩了后面的绑定仍要跑');
  assert.ok(toasts.some((t) => t.kind === 'err' && t.msg.indexOf('绑定崩了') >= 0), '绑定异常要有提示');
});

test('window error / unhandledrejection 会转成界面提示，并对同文案去重', () => {
  const { app, listeners, toasts } = loadApp();
  const fire = (type, ev) => (listeners[type] || []).forEach((fn) => fn(ev));
  fire('error', { error: new Error('点击时炸了') });
  assert.strictEqual(toasts.length, 1, '未捕获异常应提示一次');
  assert.ok(toasts[0].msg.indexOf('点击时炸了') >= 0);
  fire('error', { error: new Error('点击时炸了') });
  assert.strictEqual(toasts.length, 1, '同文案 4s 内不该重复霸占提示位');
  fire('unhandledrejection', { reason: new Error('异步没接住') });
  assert.strictEqual(toasts.length, 2, '不同异常仍要提示');
  assert.ok(toasts[1].msg.indexOf('异步没接住') >= 0);
});
