'use strict';

/**
 * 打包前清理旧安装包（用户约定：每次产生新包就删掉旧包，2026-11-26 确认）。
 *
 * 只删除 dist 下「文砚判-Windows-<版本号>-<arch>.exe」及其 .blockmap 中
 * 版本号与 package.json 当前 version 不一致的文件；当前版本与 win-unpacked、
 * builder-debug.yml 等一律不动。打包由 electron-builder 重新生成当前版本产物。
 *
 * 运行：node scripts/clean-old-installers.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const version = require(path.join(ROOT, 'package.json')).version;

if (!fs.existsSync(DIST)) {
  console.log('[clean-old-installers] dist 不存在，跳过');
  process.exit(0);
}

const re = /^文砚判-Windows-(.+)-(x64|ia32)\.exe(\.blockmap)?$/;
let removed = 0;
for (const name of fs.readdirSync(DIST)) {
  const m = name.match(re);
  if (!m) continue;
  if (m[1] === version) continue; // 当前版本保留
  const full = path.join(DIST, name);
  fs.rmSync(full, { force: true });
  removed++;
  console.log('[clean-old-installers] 已删除旧安装包：' + name);
}
console.log(`[clean-old-installers] 当前版本 ${version}，共清理 ${removed} 个旧产物文件`);
