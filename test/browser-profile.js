'use strict';
/**
 * 测试浏览器 profile 的统一落盘与清理（1.7.3 之后加入）。
 *
 * 为什么要有这个文件：以前每个 UI 套件各自把 --user-data-dir 指到 os.tmpdir()（C 盘），
 * 一是把 C 盘越堆越满，二是只在正常结束时删自己那份，脚本中途抛异常就留下垃圾目录，
 * task-archive-check 甚至把 profile 建在仓库里（test/.archive-profile）。
 *
 * 位置优先级：
 *   1) 环境变量 WY_PROFILE_ROOT（CI 或想换盘时用）
 *   2) D:/wenyan-pan/tmp/browser-profiles —— 本机工作区在 D 盘时优先用 D 盘
 *   3) 系统临时目录 —— D 盘不存在时的退路（换机器、换盘符时不至于跑不起来）
 *
 * 清理：make() 造唯一目录，cleanupOnExit() 注册进程退出钩子。Node 的 'exit' 事件在
 * 正常结束、process.exit() 以及未捕获异常导致退出时都会触发，所以崩溃路径也能删掉；
 * 目录句柄被 Edge 占着删不掉时静默放弃，不影响测试结果。
 *
 * 日志：logRoot() 走同一套优先级，但故意不自动删——run-all 结尾要把目录打印出来给人读。
 */
const os = require('os');
const path = require('path');
const fs = require('fs');

const WORKSPACE_BASE = 'D:/wenyan-pan';
const registry = [];
let hooked = false;

function root() {
  if (process.env.WY_PROFILE_ROOT) return process.env.WY_PROFILE_ROOT;
  if (fs.existsSync(WORKSPACE_BASE)) return path.join(WORKSPACE_BASE, 'tmp', 'browser-profiles');
  return path.join(os.tmpdir(), 'wenyan-browser-profiles');
}

function remove(dir) {
  if (!dir) return false;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 700 });
    return true;
  } catch (e) {
    return false;  // Edge 句柄还没放，交给下次运行或系统清理
  }
}

/** 在统一根目录下造一个本次运行独有的 profile 目录（已存在则先清掉） */
function make(tag) {
  const base = root();
  fs.mkdirSync(base, { recursive: true });
  const dir = path.join(base, String(tag).replace(/[^\w.-]+/g, '_') + '-' + process.pid + '-' + Date.now());
  remove(dir);
  return dir;
}

/** 注册进程退出时自动删除；返回原路径，方便写成 const PROFILE = cleanupOnExit(make('pdf')) */
function cleanupOnExit(dir) {
  if (!hooked) {
    hooked = true;
    process.on('exit', () => { registry.forEach(remove); });
    ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach((sig) => {
      process.once(sig, () => { registry.forEach(remove); process.exit(0); });
    });
  }
  if (dir) registry.push(dir);
  return dir;
}

/** 测试日志根目录，优先级同 profile；不自动清理，run-all 结尾要打印这个目录 */
function logRoot() {
  if (process.env.WY_LOG_ROOT) return process.env.WY_LOG_ROOT;
  if (fs.existsSync(WORKSPACE_BASE)) return path.join(WORKSPACE_BASE, 'tmp', 'test-logs');
  return os.tmpdir();
}

module.exports = { root, make, remove, cleanupOnExit, logRoot };
