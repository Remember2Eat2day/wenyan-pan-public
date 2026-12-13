'use strict';

/**
 * 在 Node 里加载 public/app.js 的假 DOM（供 *.test.js 复用，不开浏览器）。
 *
 * app.js 顶层只有 `$`/`$$` 定义、两个 window 监听注册、两个 DOMContentLoaded 绑定，
 * 真正的 DOM 读写都在函数里，所以一套「万能假元素 + 自动补齐方法」的桩就能把
 * 启动路径跑完；桩不够真时它会以 tryStage 的错误提示暴露出来，而不是静默通过。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/** style 单独造：setProperty 这类方法在真 DOM 上是函数，写成普通对象会假崩。 */
function fakeStyle() {
  const t = {};
  return new Proxy(t, {
    get(o, k) {
      if (k in o) return o[k];
      if (typeof k === 'symbol') return undefined;
      o[k] = function () { return ''; };
      return o[k];
    },
    set(o, k, v) { o[k] = v; return true; }
  });
}

/** 万能假元素：任何属性读写、任何方法调用都不报错。 */
function fakeEl(tag) {
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    style: fakeStyle(), dataset: {}, children: [], childNodes: [], classList: {
      add() {}, remove() {}, toggle() {}, contains() { return false; }
    },
    textContent: '', innerHTML: '', value: '', checked: false, hidden: false, disabled: false,
    className: '', tabIndex: 0, width: 0, height: 0
  };
  return new Proxy(node, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'symbol') return undefined;
      t[k] = function () {
        if (k === 'querySelector' || k === 'getElementById' || k === 'closest') return fakeEl('div');
        if (k === 'querySelectorAll' || k === 'getElementsByTagName') return [];
        if (k === 'getContext') return {
          fillRect() {}, clearRect() {}, drawImage() {}, getImageData() { return { data: new Uint8ClampedArray(4) }; },
          putImageData() {}, save() {}, restore() {}, setTransform() {}, beginPath() {}, closePath() {},
          moveTo() {}, lineTo() {}, stroke() {}, fill() {}, arc() {}, fillText() {}
        };
        return undefined;
      };
      return t[k];
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}

function makeEnv() {
  const listeners = {};
  const doc = {
    documentElement: fakeEl('html'),
    body: fakeEl('body'),
    head: fakeEl('head'),
    hidden: false,
    addEventListener(type, fn) { (listeners['doc:' + type] = listeners['doc:' + type] || []).push(fn); },
    removeEventListener() {},
    querySelector() { return fakeEl('div'); },
    querySelectorAll() { return []; },
    createElement(t) { return fakeEl(t); },
    createTextNode(t) { return { textContent: t }; },
    getElementById() { return fakeEl('div'); }
  };
  const store = {};
  // 浏览器里挂在 window 上的全局函数（getComputedStyle/alert…）在裸脚本里是不带前缀调用的，
  // 所以既挂 win 上也挂 sandbox 顶层，否则 app.js 会假崩成「xxx is not defined」。
  const globals = {
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
    devicePixelRatio: 1,
    innerWidth: 1440, innerHeight: 900,
    navigator: { userAgent: 'node', platform: 'Win32', clipboard: {} },
    location: { href: 'http://127.0.0.1:5188/', protocol: 'http:', host: '127.0.0.1:5188' },
    matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    setTimeout, clearTimeout, setInterval, clearInterval,
    getComputedStyle: () => fakeStyle(),
    alert() {}, confirm: () => false, prompt: () => null,
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
    Image: function () { return fakeEl('img'); },
    fetch: async () => ({ ok: true, json: async () => ({}), text: async () => '' })
  };
  const win = Object.assign({}, globals);
  const sandbox = Object.assign(globals, {
    window: win,
    document: doc,
    console,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
      clear: () => { Object.keys(store).forEach((k) => delete store[k]); }
    },
    Uint8Array, Uint8ClampedArray, ArrayBuffer, Float32Array, DataView, TextEncoder, Blob: function () {}, URL,
    performance: { now: () => Date.now() }
  });
  sandbox.globalThis = sandbox;
  return { sandbox, listeners, store };
}

/** 加载 app.js，并把 toast 换成收集器，便于断言「有没有把异常告诉用户」。 */
function loadApp(appPath) {
  const src = fs.readFileSync(appPath || path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const { sandbox, listeners, store } = makeEnv();
  vm.runInNewContext(src, sandbox, { filename: 'public/app.js', timeout: 20000 });
  const toasts = [];
  sandbox.toast = (msg, kind) => { toasts.push({ msg: String(msg), kind }); };
  return { app: sandbox, listeners, store, toasts, source: src };
}

module.exports = { loadApp, fakeEl, fakeStyle };
