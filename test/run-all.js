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
 *   node test/run-all.js --node          # 只跑纯 Node 套件（*.test.js）
 *   node test/run-all.js --ui            # 只跑浏览器套件
 * 日志落在系统临时目录，仓库里不产生文件；结尾会打印日志目录。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEST_DIR = path.join(ROOT, 'test');
const NODE = process.execPath;
const RUN_ID = Date.now();
const LOG_DIR = path.join(os.tmpdir(), 'wy-run-all-' + RUN_ID);

// 不入库、不该出现在汇总里的文件：产物校验依赖 dist，dbg-* 是调试残留。
const NEVER = {
  'run-all.js': '本脚本',
  'package-verify.js': '校验 dist 安装包产物，请打包后单独运行',
};
const isJunk = (f) => /^dbg[-.]/.test(f);

// 套件的外部依赖。缺了就记「跳过」，不要让它崩成代码缺陷。
const ENV_REQUIRES = {
  'score-detail-check.js': ['python', 'openpyxl'],
  'ocr-region-live-check.js': ['python', 'PIL'],
  'align-check.js': ['python', 'fitz'],
  'align-template-pdf-check.js': ['python', 'fitz'],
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

function pyImport(mod) {
  const r = spawnSync('python', ['-c', 'import ' + mod], { encoding: 'utf8' });
  return r.error ? 'python 不可用' : (r.status === 0 ? '' : (r.stderr || '').split('\n').find((l) => /Error/.test(l)) || '导入失败');
}

async function main() {
  const argv = process.argv.slice(2);
  const jobsIdx = argv.indexOf('--jobs');
  const JOBS = jobsIdx >= 0 ? Math.max(1, Math.min(4, Number(argv[jobsIdx + 1]) || 1)) : 1;
  const flags = new Set(argv.filter((a) => a.startsWith('--') && a !== '--jobs'));
  const filters = argv.filter((a) => !a.startsWith('--') && (jobsIdx < 0 || a !== argv[jobsIdx + 1]));
  fs.mkdirSync(LOG_DIR, { recursive: true });

  const EDGE = findEdge();
  let files = fs.readdirSync(TEST_DIR).filter((f) => f.endsWith('.js') && !NEVER[f] && !isJunk(f));
  if (flags.has('--node')) files = files.filter((f) => f.endsWith('.test.js'));
  if (flags.has('--ui')) files = files.filter((f) => !f.endsWith('.test.js'));
  if (filters.length) files = files.filter((f) => filters.some((k) => f.toLowerCase().includes(k.toLowerCase())));

  console.log('套件 ' + files.length + ' 个 · 并行 ' + JOBS + ' · 日志 ' + LOG_DIR + '\n');

  // 共享一个服务端：浏览器套件都读 APP_URL，统一指到这里。
  const srvPort = await pickPort(5188);
  const srv = spawn(NODE, ['server.js', '--port', String(srvPort)], {
    cwd: ROOT, stdio: 'ignore',
    // server.js 的端口优先级是 PORT > --port，清掉外层可能残留的 PORT，避免服务起在别的端口上
    env: Object.assign({}, process.env, { PORT: '' })
  });
  for (let i = 0; i < 20 && !(await get('http://127.0.0.1:' + srvPort + '/api/health', 900)); i++) await sleep(300);
  console.log('测试服务 http://127.0.0.1:' + srvPort + '\n');

  const results = [];
  let nextCdp = 9700;
  const runOne = async (f) => {
    const isUi = !f.endsWith('.test.js');
    const tag = f.replace(/\.js$/, '');
    const log = path.join(LOG_DIR, tag + '.log');
    const env = Object.assign({}, process.env);
    const t0 = Date.now();

    for (const m of (ENV_REQUIRES[f] || [])) {
      if (m === 'python') continue;
      const why = pyImport(m);
      if (why) return { f, status: 'SKIP', pass: 0, fail: 0, ms: 0, note: '缺 ' + m + '（' + why + '）' };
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
      profile = path.join(os.tmpdir(), "wy-run-" + RUN_ID + "-" + tag);
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 700 }); } catch (e) { /* 旧目录删不掉就换个名字复用无碍 */ }
      browser = spawn(EDGE, ['--headless=new', '--no-first-run', '--disable-gpu',
        '--remote-debugging-port=' + cdp, '--user-data-dir=' + profile,
        'http://127.0.0.1:' + srvPort + '/'], { stdio: 'ignore', windowsHide: true });
      for (let i = 0; i < 30 && !(await get('http://127.0.0.1:' + cdp + '/json/version', 900)); i++) await sleep(400);
      env.CDP_PORT = String(cdp);
      env.APP_URL = 'http://127.0.0.1:' + srvPort + '/';
    }
    if (want) env.TEST_PORT = String(want);

    const r = spawnSync(NODE, ['test/' + f], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 64 << 20 });
    const out = (r.stdout || '') + (r.stderr || '');
    fs.writeFileSync(log, out);
    if (browser) { spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' }); }
    // Edge 退出后句柄还会赖一会儿，删不掉就交给系统临时目录，不影响结果
    if (profile) try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 700 }); } catch (e) { /* 忽略 */ }

    // 各套件汇总行格式不统一（「通过 N 项，失败 M 项」/「合计 N 项」/「失败 M 项」/纯 prose/assert），
    // 所以失败数与通过数各自取最后一次出现，取不到就退回数 ✓ / ✗ 行。
    const last = (src) => {
      const g = new RegExp(src, 'g'); let m = null, x;
      while ((x = g.exec(out))) m = x;
      return m;
    };
    const failM = last(/失败\s*(\d+)\s*(?:项|组|个)?/);
    const passM = last(/(?:通过|合计)\s*(\d+)\s*(?:项|组断言|组|个)/);
    const cross = (out.match(/^\s*✗/gm) || []).length;
    const tick = (out.match(/^\s*✓/gm) || []).length;
    const fail = failM ? Number(failM[1]) : cross;
    const pass = passM ? Number(passM[1]) : tick;
    const errLine = (out.split('\n').filter((l) => /^\s*(Error|验证异常|运行异常)[:]|(?:TypeError|ReferenceError|SyntaxError):/.test(l)).pop() || '').trim().slice(0, 90);
    let status, note = '';
    if (fail > 0) { status = 'FAIL'; note = r.status !== 0 && errLine ? errLine : ''; }
    else if (r.status !== 0 || errLine) { status = 'CRASH'; note = errLine || '非零退出 ' + r.status; }
    else { status = 'PASS'; if (!failM && !passM && !tick) note = '断言式套件，按退出码判定'; }
    return { f, status, pass, fail, ms: Date.now() - t0, note };
  };

  const mark = { PASS: '✓', FAIL: '✗', CRASH: '!', SKIP: '-' };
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
  const bad = n('FAIL') + n('CRASH');
  console.log('\n汇总：通过 ' + n('PASS') + ' · 失败 ' + n('FAIL') + ' · 崩溃 ' + n('CRASH') + ' · 跳过 ' + n('SKIP') + '（共 ' + results.length + '）');
  const badList = results.filter((x) => x.status === 'FAIL' || x.status === 'CRASH');
  if (badList.length) console.log('待处理：' + badList.map((x) => x.f).join(', '));
  if (bad) console.log('明细日志：' + LOG_DIR);

  srv.kill();
  process.exit(bad ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
