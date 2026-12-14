#!/usr/bin/env node
'use strict';

/**
 * 一键跑全套测试。
 *
 * 之前浏览器套件要手工「起服务 + 起 headless Edge + 设 CDP_PORT/APP_URL」才能跑，
 * 麻烦到长期没人全跑，红测试因此越积越多。这个脚本把这套环境搭起来：
 *   - 每个套件用全新的 Edge 用户目录（localStorage 不串味）+ 独立 CDP 端口
 *   - 结果按 通过 / 失败 / 崩溃 / 跳过 分类汇总，退出码反映真实状态
 *   - 缺运行条件的套件先自检并报「跳过 + 原因」，不再崩在最后一步冒充代码缺陷
 *
 * 用法（从仓库根目录）：
 *   node test/run-all.js                 # 全跑
 *   node test/run-all.js regrade pdf     # 只跑名字里含这些关键字的
 *   node test/run-all.js --jobs 2        # 并行 2 个浏览器实例（默认 1）
 *                                        # 注意：浏览器档用 2 并行时，large-resume / new-features /
 *                                        # next-hint / settings-overview / task-archive 这五个时序
 *                                        # 敏感套件会假红（共享服务 + 两个实例抢资源）。串行重跑
 *                                        # 全绿（2026-12-11 实测）。要判真伪就单跑这几个。
 *   node test/run-all.js --node          # 只跑纯 Node 套件（*.test.js）
 *   node test/run-all.js --ui            # 只跑浏览器套件
 *   node test/run-all.js --gate          # 门禁：*.test.js + 不依赖浏览器的 check（快、零窗口）
 *   node test/run-all.js --slow          # 慢档：单跑耗时 >10s 的套件（这档超时放宽到 10 分钟）
 *   node test/run-all.js --gate --strict # 门禁 + 把「跳过」也计为不通过
 *   node test/run-all.js --gate --json   # 机器可读结果（供前后对比/耗时趋势用）
 * 判定口径：跑完零断言记 FAKE 不算通过；命中 EXPECTED_RED 记 KNOWN 不拦，
 * 但「预期红却绿了」记 STALE 提醒清表——否则清单会变成藏红灯的地方。
 * 日志落在 browser-profile.js 管的临时根目录（本机为 D 盘），仓库里不产生文件；结尾会打印日志目录。
 */
const browserProfile = require('./browser-profile.js');
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEST_DIR = path.join(ROOT, 'test');
const NODE = process.execPath;
const RUN_ID = Date.now();
const LOG_DIR = path.join(browserProfile.logRoot(), 'wy-run-all-' + RUN_ID);

// 不入库、不该出现在汇总里的文件：产物校验依赖 dist，dbg-* 是调试残留。
const NEVER = {
  'run-all.js': '本脚本',
  'package-verify.js': '校验 dist 安装包产物，请打包后单独运行',
  // 被 require 的桩与工具，不是套件：当套件跑必然「零断言」，会在默认档里冒充代码缺陷
  'browser-profile.js': '浏览器 profile 工具，被各浏览器套件 require',
  'app-sandbox.js': '假 DOM 加载器，被 startup-resilience / grading-payload-parity require'
};
const isJunk = (f) => /^dbg[-.]/.test(f);

// 门禁白名单：*.test.js 之外，这几个 check 也不需要浏览器/外部模型，实测可离线跑绿。
// 按文件名猜不行——54 个 *-check.js 里有 49 个引用 CDP_PORT/APP_URL/browser-profile，
// 只有这几个三者全无，所以显式列举，不做后缀判断。
const GATE_CHECKS = [
  'question-channel-check.js',
  'subject-global-check.js',
  'ocr-compat-mode-check.js',
  'ocr-region-live-check.js'
];
// 慢档单独跑：align-check 实测 39.5s（python 现场生成合成卡），pdf-large-check 是 150 页
// 大任务专项（实测 >90s，会在门禁档里被读成 TIMEOUT），混在门禁里会让人懒得跑，于是踢出去。
const SLOW_CHECKS = ['align-check.js', 'pdf-large-check.js'];

// 单套件超时：不给 timeout 的话，一个 hang 住的套件会让整轮永远不返回，
// 这是门禁最不能接受的性质（宁可报 TIMEOUT 也不许无声等待）。
const SUITE_TIMEOUT_MS = Number(process.env.WY_SUITE_TIMEOUT || 90000);
// 慢档上限取 10 分钟：pdf-large-check 实测 386s（150 页真实 PDF 全链路），
// 原来的 300s 会把它读成 TIMEOUT——那是等待上限不够，不是程序坏了。
const SLOW_TIMEOUT_MS = Number(process.env.WY_SLOW_TIMEOUT || 600000);

// 已知红灯：命中只记 KNOWN、不拦门禁，但必须写清理由，且绿了要报 STALE 提醒删条目。
// 这里只放「环境/待办导致的红」，不放「我还没修的代码缺陷」。
// task-archive-check 曾挂在这里（审计判它「本机归档根目录未设置必红」），2026-12-11 浏览器档
// 首跑 30 项全绿，条目已删——留着就是给以后的真红灯预留藏身处。
const EXPECTED_RED = {

};

// 套件的外部依赖。缺了就记「跳过」，不要让它崩成代码缺陷。
// 依赖写错方向比没写更糟：align-check 真正用的是 .venv-align 里的 cv2（那里没有 fitz），
// 原先记 fitz 会让一个能跑绿的套件永久 SKIP；align-template-pdf-check 根本不碰 python，
// 却挂着 python+fitz，等于给浏览器套件凭空装了个跳过理由（2026-12-11 逐套件实测核对）。
const ENV_REQUIRES = {
  'ui-check.js': {interp:'python',mods:['openpyxl']},
  'score-detail-check.js': { interp: 'python', mods: ['openpyxl'] },
  'ocr-region-live-check.js': { interp: 'python', mods: ['PIL'] },
  'align-check.js': { interp: 'align', mods: ['cv2'] }
};
// 这些套件会自己在固定端口起服务，桌面版在跑就会撞车。
const NEEDS_FREE_PORT = { 'persist-check.js': 5198 };

function findEdge() {
  const cands = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ];
  return cands.find((p) => fs.existsSync(p));
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}
async function pickPort(from) {
  for (let p = from; p < from + 40; p++) if (await portFree(p)) return p;
  throw new Error('找不到可用端口');
}
const get = (url, ms) => new Promise((resolve) => {
  const req = http.get(url, (res) => {
    let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve(t));
  });
  req.setTimeout(ms || 2000, () => { req.destroy(); resolve(''); });
  req.on('error', () => resolve(''));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// align 系套件自己也是这个优先级（align-check.js 头部），探测必须跟它一致，否则会误跳过。
const ALIGN_PY = path.join(ROOT, '.venv-align', 'Scripts', 'python.exe');
function pythonInterp(kind) {
  return kind === 'align' && fs.existsSync(ALIGN_PY) ? ALIGN_PY : 'python';
}
function pyImport(mod, interp) {
  const r = spawnSync(interp, ['-c', 'import ' + mod], { encoding: 'utf8' });
  return r.error ? interp + ' 不可用' : (r.status === 0 ? '' : (r.stderr || '').split('\n').find((l) => /Error/.test(l)) || '导入失败');
}

async function main() {
  const argv = process.argv.slice(2);
  const jobsIdx = argv.indexOf('--jobs');
  const JOBS = jobsIdx >= 0 ? Math.max(1, Math.min(4, Number(argv[jobsIdx + 1]) || 1)) : 1;
  const flags = new Set(argv.filter((a) => a.startsWith('--') && a !== '--jobs'));
  const filters = argv.filter((a) => !a.startsWith('--') && (jobsIdx < 0 || a !== argv[jobsIdx + 1]));
  fs.mkdirSync(LOG_DIR, { recursive: true });

  const EDGE = findEdge();
  const all = fs.readdirSync(TEST_DIR).filter((f) => f.endsWith('.js') && !NEVER[f] && !isJunk(f));
  // 要不要起 Edge 取决于套件自己读不读 CDP/APP_URL，不看后缀：GATE_CHECKS 不是 *.test.js
  // 却也不需要浏览器，按「非 .test.js 即浏览器」判会白起一个 Edge 实例。
  const browserRef = /CDP_PORT|APP_URL|browser-profile|launchBrowser/;
  const needsBrowser = (f) => {
    try { return browserRef.test(fs.readFileSync(path.join(TEST_DIR, f), 'utf8')); }
    catch (e) { return false; }
  };
  let files = all;
  if (flags.has('--node')) files = all.filter((f) => f.endsWith('.test.js'));
  if (flags.has('--gate')) files = all.filter((f) => f.endsWith('.test.js') || GATE_CHECKS.indexOf(f) >= 0);
  if (flags.has('--slow')) files = all.filter((f) => SLOW_CHECKS.indexOf(f) >= 0);
  if (flags.has('--ui')) files = all.filter(needsBrowser);
  if (filters.length) files = files.filter((f) => filters.some((k) => f.toLowerCase().includes(k.toLowerCase())));

  const tier = flags.has('--gate') ? 'gate' : flags.has('--slow') ? 'slow'
    : flags.has('--node') ? 'node' : flags.has('--ui') ? 'ui' : 'all';
  console.log('档位 ' + tier + ' · 套件 ' + files.length + ' 个 · 并行 ' + JOBS + ' · 日志 ' + LOG_DIR + '\n');

  // 共享一个服务端：浏览器套件都读 APP_URL，统一指到这里。
  const srvPort = await pickPort(5188);
  // 对齐模板必须指到本轮临时目录：src/align.js 在 WENYAN_TEMPLATE_DIR 缺省时回落到
  // ~/.wenyan-pan/templates —— 那是用户的真实模板位置，测试写进去就把她的空白卡覆盖了
  // （2026-12-11 首跑实测：留下一个 159 字节的 40×40 PNG 桩，还顶着 .jpg 的名字）。
  const tplDir = path.join(browserProfile.logRoot(), 'wy-templates-' + RUN_ID);
  fs.mkdirSync(tplDir, { recursive: true });
  // 下载接口使用隔离目录中的惰性测试字节，不访问真实安装包或发布目录。
  const distFixture=path.join(tplDir,'fixture');
  fs.mkdirSync(distFixture,{recursive:true});
  fs.writeFileSync(path.join(distFixture,'文砚判-Windows-1.7.14-x64.exe'),'test fixture only');
  const srv = spawn(NODE, ['server.js', '--port', String(srvPort)], {
    cwd: ROOT, stdio: 'ignore',
    // server.js 的端口优先级是 PORT > --port，清掉外层可能残留的 PORT，避免服务起在别的端口上
    env: Object.assign({}, process.env, { PORT: '', WENYAN_TEMPLATE_DIR: tplDir, NODE_ENV:'test', WENYAN_TEST_DIST:distFixture })
  });
  for (let i = 0; i < 20 && !(await get('http://127.0.0.1:' + srvPort + '/api/health', 900)); i++) await sleep(300);
  console.log('测试服务 http://127.0.0.1:' + srvPort + '\n');

  const results = [];
  let nextCdp = 9700;
  const runOne = async (f) => {
    const isUi = needsBrowser(f);
    const tag = f.replace(/\.js$/, '');
    const log = path.join(LOG_DIR, tag + '.log');
    const env = Object.assign({}, process.env, { WENYAN_TEMPLATE_DIR: tplDir, PYTHONIOENCODING:'utf-8' });
    const t0 = Date.now();

    const req = ENV_REQUIRES[f];
    if (req) {
      const interp = pythonInterp(req.interp);
      for (const m of req.mods) {
        const why = pyImport(m, interp);
        if (why) return { f, status: 'SKIP', pass: 0, fail: 0, ms: 0, note: '缺 ' + m + '（' + why + '，用 ' + interp + '）' };
      }
    }
    const want = NEEDS_FREE_PORT[f];
    if (want) {
      // 只看能不能 bind 不够：桌面版在监听时，本机仍可能 bind 成功，但浏览器的请求会被打包版接走，
      // 于是测的是安装包里旧代码（persist-check 就是这样读出打包版的默认模型）。所以先问一句 HTTP。
      const busy = await get('http://127.0.0.1:' + want + '/api/health', 800);
      if (busy || !(await portFree(want))) {
        let ver = '';
        try { ver = JSON.parse(busy).version || ''; } catch (e) { /* 不是本程序的响应 */ }
        return { f, status: 'SKIP', pass: 0, fail: 0, ms: 0,
          note: '端口 ' + want + ' 已有服务' + (ver ? '（文砚判 ' + ver + '，多半是桌面版在跑）' : '') + '，先退出桌面版再跑这个套件' };
      }
    }

    let child = null, browser = null, profile = null, cdp = 0;
    if (isUi) {
      if (!EDGE) return { f, status: 'SKIP', pass: 0, fail: 0, ms: 0, note: '没找到 Edge' };
      cdp = nextCdp++;
      profile = browserProfile.cleanupOnExit(browserProfile.make("run-" + tag));
      browser = spawn(EDGE, ['--headless=new', '--window-size=1440,1000', '--no-first-run', '--disable-gpu',
        '--remote-debugging-port=' + cdp, '--user-data-dir=' + profile,
        'http://127.0.0.1:' + srvPort + '/'], { stdio: 'ignore', windowsHide: true });
      for (let i = 0; i < 30 && !(await get('http://127.0.0.1:' + cdp + '/json/version', 900)); i++) await sleep(400);
      env.CDP_PORT = String(cdp);
      env.APP_URL = 'http://127.0.0.1:' + srvPort + '/';
    }
    if (want) env.TEST_PORT = String(want);

    const tmo = SLOW_CHECKS.indexOf(f) >= 0 ? SLOW_TIMEOUT_MS : SUITE_TIMEOUT_MS;
    const r = spawnSync(NODE, ['test/' + f], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 64 << 20, timeout: tmo });
    const timedOut = !!(r.error && /ETIMEDOUT|timed out/i.test(String(r.error.code || '') + String(r.error.message || '')));
    const spawnFailed = !!(r.error && !timedOut);
    // 超时也必须留下已产出的部分：以前丢成空串，于是最需要证据的时候恰好没有证据
    const out = (r.stdout || '') + (r.stderr || '');
    fs.writeFileSync(log, out);
    if (browser) { spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' }); }
    // Edge 退出后句柄还会赖一会儿，删不掉就交给系统临时目录，不影响结果
    if (profile) try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 700 }); } catch (e) { /* 忽略 */ }

    // 各套件汇总行格式不统一（「通过 N 项，失败 M 项」/「合计 N 项」/「失败 M 项」/纯 prose/assert），
    // 所以失败数与通过数各自取最后一次出现，取不到就退回数 ✓ / ✗ 行。
    // m 标志必需的：TAP 的「# pass 8」是带行首锚点的逐行匹配，少了 m 只在整串首尾尝试，
    // 结果 9 个 node:test 套件全线读成 0 断言（2026-12-11 首轮门禁实测）。
    const last = (src) => {
      const g = new RegExp(src, 'gm'); let m = null, x;
      while ((x = g.exec(out))) m = x;
      return m;
    };
    const failM = last(/失败\s*(\d+)\s*(?:项|组|个)?/);
    const passM = last(/(?:通过|合计)\s*(\d+)\s*(?:项|组断言|组|个)/);
    // node:test 的汇总行是「# pass 8 / # fail 0 / # skipped 0」（非 TTY 下用 # 前缀，
    // TTY 下用 ℹ 前缀）。原来只认中文汇总行和 ✓/✗，导致 9 个 node:test 套件全部报
    // 「通过 0 / 失败 0」，一个空跑的套件也能读成绿灯。
    const tap = (key) => { const m = last(String.raw`^\s*(?:#|ℹ)\s*` + key + String.raw`\s+(\d+)\s*$`); return m ? Number(m[1]) : null; };
    const tapPass = tap('pass'); const tapFail = tap('fail'); const tapSkip = tap('skipped');
    const cross = (out.match(/^\s*✗/gm) || []).length;
    const tick = (out.match(/^\s*✓/gm) || []).length;
    const fail = failM ? Number(failM[1]) : (tapFail !== null ? tapFail : cross);
    const pass = passM ? Number(passM[1]) : (tapPass !== null ? tapPass : tick);
    const errLine = (out.split('\n').filter((l) => /^\s*(Error|验证异常|运行异常)[:]|(?:TypeError|ReferenceError|SyntaxError):/.test(l)).pop() || '').trim().slice(0, 90);
    const selfSkip = out.match(/^\s*SKIP[：:]\s*(.+)$/m);
    let status, note = '';
    if (timedOut) { status = 'TIMEOUT'; note = '超过 ' + Math.round(tmo / 1000) + 's 未返回，已强杀'; }
    else if (spawnFailed) { status = 'CRASH'; note = '子进程未能启动：' + String((r.error && r.error.code) || r.error.message).slice(0, 60); }
    else if (fail > 0) { status = 'FAIL'; note = r.status !== 0 && errLine ? errLine : ''; }
    else if (r.status !== 0 || errLine) { status = 'CRASH'; note = errLine || '非零退出 ' + r.status; }
    // 套件自己判定「本机缺条件」后主动跳过（如 ocr-region-live-check 的引擎探测）：
    // 这类以退出码 0 + 零断言收场，不区分出来就会被下面的零断言规则误判成 FAKE。
    else if (pass === 0 && selfSkip) { status = 'SKIP'; note = '套件自报跳过：' + selfSkip[1].trim().slice(0, 70); }
    else if (pass === 0 && tapSkip !== 1) {
      // 零断言不算通过：正则被吃、fixture 没生成、断言全被条件跳过，都会以这种「绿」出现。
      status = 'FAKE';
      note = '跑完零断言' + (tapSkip ? '（skipped ' + tapSkip + '）' : '') + '，按不通过计';
    }
    else { status = 'PASS'; }
    if (status !== 'PASS' && EXPECTED_RED[f]) { note = EXPECTED_RED[f] + ' ｜ 原：' + (note || status); status = 'KNOWN'; }
    // 反过来的假也要报：挂着「预期红」的套件绿了，说明问题已修或测试失效，条目该删。
    if (status === 'PASS' && EXPECTED_RED[f]) { status = 'STALE'; note = '预期红清单里的套件变绿了，请删掉这条 EXPECTED_RED'; }
    return { f, status, pass, fail, ms: Date.now() - t0, note };
  };

  const mark = { PASS: '✓', FAIL: '✗', CRASH: '!', SKIP: '-', TIMEOUT: 'T', FAKE: 'F', KNOWN: 'k', STALE: 'S' };
  const fmt = (x) => ' ' + (mark[x.status] || '?') + ' ' + x.f.padEnd(34)
    + (' ' + x.status).padEnd(8)
    + ('通过 ' + x.pass + ' / 失败 ' + x.fail).padEnd(18)
    + ((x.ms / 1000).toFixed(1) + 's').padEnd(7) + (x.note || '');

  const queue = files.slice();
  const workers = Array.from({ length: JOBS }, async () => {
    while (queue.length) {
      const x = await runOne(queue.shift());
      results.push(x);
      console.log(fmt(x));
    }
  });
  await Promise.all(workers);

  results.sort((a, b) => a.f.localeCompare(b.f));
  const n = (s) => results.filter((x) => x.status === s).length;
  // KNOWN 不拦（挂着理由的预期红），STALE 要拦：清单里的条目变绿说明缺陷已修或测试失效，
  // 条目继续留着就等于给以后的真红灯预留藏身处。
  const bad = n('FAIL') + n('CRASH') + n('FAKE') + n('TIMEOUT') + n('STALE')
    + (flags.has('--strict') ? n('SKIP') : 0);
  const assertions = results.reduce((s, x) => s + (x.pass || 0) + (x.fail || 0), 0);
  console.log('\n汇总：套件 ' + results.length
    + ' · 通过 ' + n('PASS') + ' · 断言 ' + assertions
    + ' · 失败 ' + n('FAIL') + ' · 零断言 ' + n('FAKE') + ' · 超时 ' + n('TIMEOUT')
    + ' · 崩溃 ' + n('CRASH') + ' · 预期红 ' + n('KNOWN') + ' · 待清 ' + n('STALE')
    + ' · 跳过 ' + n('SKIP'));
  const BLOCK = ['FAIL', 'CRASH', 'FAKE', 'TIMEOUT', 'STALE'];
  const badList = results.filter((x) => BLOCK.indexOf(x.status) >= 0);
  if (badList.length) console.log('待处理：' + badList.map((x) => x.f + '[' + x.status + ']').join(', '));
  const knownList = results.filter((x) => x.status === 'KNOWN');
  if (knownList.length) console.log('预期红：' + knownList.map((x) => x.f).join(', '));
  const skips = results.filter((x) => x.status === 'SKIP');
  if (skips.length) console.log('跳过原因：' + skips.map((x) => x.f.replace(/\.js$/, '') + '→' + x.note).join('；'));
  if (bad) console.log('明细日志：' + LOG_DIR);
  if (flags.has('--json')) {
    console.log(JSON.stringify({ runId: RUN_ID, ms: Date.now() - RUN_ID, tier: tier, bad, results }));
  }

  srv.kill();
  // 本轮模板桩留在临时目录里，跟浏览器 profile 同一个根，不进仓库也不碰用户数据
  console.log('模板目录：' + tplDir);
  process.exit(bad ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
