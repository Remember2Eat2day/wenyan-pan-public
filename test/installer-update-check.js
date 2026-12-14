'use strict';

/**
 * 安装包下载与检查更新专项（1.0.25）。
 *
 * 运行方式：
 *   RUN_TEST=installer-update-check.js RUN_PORT=5352 RUN_CDP=9352 node test/.tmp-runner.js
 *
 * 覆盖：
 *   1) 服务端 latest 接口返回最新版本与下载链接；
 *   2) 下载接口白名单：非法文件名 400、合法文件流式返回 MZ 头；
 *   3) 下载卡片挂在全局设置面板内，版本号与下载按钮自动填充；
 *   4) 更新地址可编辑保存，改坏地址后检查更新给出连不上提示；发现新版本时只写卡片不打扰。
 */
const CDP_PORT = Number(process.env.CDP_PORT || 9352);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5352/';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    require('http').get(url, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => resolve(JSON.parse(t)));
    }).on('error', reject);
  });
}

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.pending.has(msg.id)) {
        const { resolve, reject } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
    return c;
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const detail = (d.exception && (d.exception.description || d.exception.value)) || d.text;
      throw new Error(detail + (d.lineNumber !== undefined ? ` (line ${d.lineNumber})` : ''));
    }
    return r.result.value;
  }
}

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + '\n      ' + JSON.stringify(detail)); }
}

(async () => {
  const list = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = list.find((x) => x.type === 'page' && x.url.indexOf(APP_URL) >= 0) || list.find((x) => x.type === 'page');
  if (!page) throw new Error('未找到页面 target');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: APP_URL });
  for (let i = 0; i < 40; i++) {
    if (await cdp.eval(`document.readyState === 'complete' && typeof state !== 'undefined'`)) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  console.log('\n[服务端接口]');
  const api = JSON.parse(await cdp.eval(`(async function(){
    const r = await fetch('/api/installer/latest');
    const j = await r.json();
    return JSON.stringify({ status: r.status, ok: j.ok, version: j.installer && j.installer.version, hasUrl: !!j.downloadUrl });
  })()`));
  check('latest 接口返回最新安装包', api.status === 200 && api.ok && !!api.version && api.hasUrl, api);

  const bad = JSON.parse(await cdp.eval(`(async function(){
    const r = await fetch('/api/installer/download?file=' + encodeURIComponent('../package.json'));
    return JSON.stringify({ status: r.status });
  })()`));
  check('非法文件名被 400 拦截', bad.status === 400, bad);

  const head = JSON.parse(await cdp.eval(`(async function(){
    const latest = await (await fetch('/api/installer/latest')).json();
    const r = await fetch(latest.downloadUrl, { method: 'HEAD' });
    return JSON.stringify({ status: r.status, type: r.headers.get('content-type'), len: r.headers.get('content-length') });
  })()`));
  check('合法下载 HEAD 返回 200 且是二进制流', head.status === 200 && head.type === 'application/octet-stream' && Number(head.len) > 0, head);

  console.log('\n[设置页下载卡片]');
  await cdp.eval(`switchModule('settings'); true`);
  for (let i=0;i<60;i++) {
    if (await cdp.eval(`document.getElementById('btnDownloadInstaller')?.getAttribute('href')?.includes('/api/installer/download')`)) break;
    await new Promise(r=>setTimeout(r,100));
  }
  const card = JSON.parse(await cdp.eval(`(function(){
    const card = document.getElementById('installerCard');
    const btn = document.getElementById('btnDownloadInstaller');
    const panel = card && card.closest('.panel[data-settings-area]');
    return JSON.stringify({
      panel: !!panel,
      area: panel ? panel.dataset.settingsArea : null,
      cardVisible: card && !card.hidden,
      versionText: document.getElementById('installerVersion').textContent,
      href: btn && btn.getAttribute('href'),
      note: document.getElementById('installerNote').textContent
    });
  })()`));
  check('下载卡片挂在全局设置某个面板下', card.panel && !!card.area, card);
  check('下载卡片自动填出版本号', card.cardVisible && /最新版本/.test(card.versionText), card);
  check('下载按钮指向服务端下载接口', card.href && card.href.indexOf('/api/installer/download?file=') >= 0, card);

  console.log('\n[更新地址保存]');
  const saved = JSON.parse(await cdp.eval(`(function(){
    const input = document.getElementById('cfgUpdateUrl');
    input.value = 'http://127.0.0.1:9999';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const stored = JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1') || '{}');
    return JSON.stringify({ state: state.updateUrl, stored: stored.updateUrl });
  })()`));
  check('更新地址改动后写入 state 与 localStorage', saved.state === 'http://127.0.0.1:9999' && saved.stored === 'http://127.0.0.1:9999', saved);

  const fail = JSON.parse(await cdp.eval(`(async function(){
    await checkForUpdate(false);
    return JSON.stringify({ note: document.getElementById('installerNote').textContent });
  })()`));
  check('连不上更新服务器时给出通俗提示', /连不上更新服务器/.test(fail.note), fail);

  console.log('\n[发现新版本不打扰 1.2.5]');
  // stub fetch 返回「服务端 1.0.26 / 安装包 1.1.0」，并 stub confirm 计数：自动与手动检查都不该弹窗
  const skip = JSON.parse(await cdp.eval(`(async function(){
    var realFetch = window.fetch, realConfirm = window.confirm;
    var asks = 0;
    window.fetch = function(){ return Promise.resolve({
      ok: true, json: function(){ return Promise.resolve({
        ok: true, currentVersion: '1.0.26',
        installer: { version: '1.1.0', fileName: '文砚判-Windows-1.1.0-x64.exe', size: 100 },
        downloadUrl: '/api/installer/download?file=x'
      }); }
    }); };
    window.confirm = function(){ asks++; return false; };
    await checkForUpdate(true);   // 打开程序时的自动检查
    var auto = { asks: asks, note: document.getElementById('installerNote').textContent };
    await checkForUpdate(false);  // 老师自己点「检查更新」
    var manual = { asks: asks, note: document.getElementById('installerNote').textContent };
    window.fetch = realFetch; window.confirm = realConfirm;
    return JSON.stringify({ auto: auto, manual: manual });
  })()`));
  check('自动检查发现新版本只写卡片、不弹窗', skip.auto.asks === 0 && /发现新版本 1\.1\.0/.test(skip.auto.note), skip);
  check('手动点检查更新同样不弹窗，指引去卡片下载', skip.manual.asks === 0 && /下载最新版安装包/.test(skip.manual.note), skip);

  console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项\n');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
