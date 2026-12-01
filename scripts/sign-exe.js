'use strict';
/**
 * 给打包出来的 exe 写入图标与版本信息。
 *
 * 为什么需要这个脚本：本机没有管理员权限，electron-builder 下载 winCodeSign 时
 * 解压会卡在「无法创建符号链接」（压缩包里带了 macOS 的 dylib），
 * 于是 rcedit 那一步根本执行不到，exe 就一直显示 Electron 默认图标。
 *
 * 解法：先用 -c.win.signAndEditExecutable=false 完成打包（跳过 rcedit），
 * 再手工调用 electron-builder 缓存里现成的 rcedit-x64.exe 补上图标和版本号。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
// 允许传一个输出目录做验证，默认就是 dist
const OUT_ROOT = process.argv[2] || 'dist';
const exePath = path.isAbsolute(OUT_ROOT)
  ? path.join(OUT_ROOT, 'win-unpacked', `${pkg.productName}.exe`)
  : path.join(ROOT, OUT_ROOT, 'win-unpacked', `${pkg.productName}.exe`);
const iconPath = path.join(ROOT, 'build', 'icon.ico');

if (!fs.existsSync(exePath)) {
  console.error(`找不到 exe：${exePath}`);
  process.exit(1);
}
if (!fs.existsSync(iconPath)) {
  console.error(`找不到图标：${iconPath}`);
  process.exit(1);
}

/** 在 electron-builder 的缓存里找 rcedit，挑一个解压完整的 */
function findRcedit() {
  const cache = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache', 'winCodeSign');
  let dirs = [];
  try {
    dirs = fs.readdirSync(cache);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const p = path.join(cache, d, 'rcedit-x64.exe');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const rcedit = findRcedit();
if (!rcedit) {
  console.error('缓存里没有 rcedit-x64.exe，跳过图标写入（exe 会显示 Electron 默认图标）');
  process.exit(1);
}

const args = [
  exePath,
  '--set-icon',
  iconPath,
  '--set-version-string',
  'ProductName',
  pkg.productName,
  '--set-version-string',
  'FileDescription',
  pkg.description,
  '--set-version-string',
  'CompanyName',
  pkg.author || pkg.productName,
  '--set-version-string',
  'LegalCopyright',
  pkg.license || '',
  '--set-version-string',
  'OriginalFilename',
  `${pkg.productName}.exe`,
  '--set-file-version',
  pkg.version,
  '--set-product-version',
  pkg.version,
];

/** 校验图标是否真的写进去了：直接在大文件里找 ICO 的原始图像数据 */
function iconEmbedded() {
  const ico = fs.readFileSync(iconPath);
  const count = ico.readUInt16LE(4);
  let biggest = null;
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    const size = ico.readUInt32LE(off + 8);
    const dataOff = ico.readUInt32LE(off + 12);
    if (!biggest || size > biggest.size) biggest = { size, data: ico.subarray(dataOff, dataOff + size) };
  }
  const exe = fs.readFileSync(exePath);
  return biggest ? exe.indexOf(biggest.data) >= 0 : false;
}

try {
  // 一次性传完参数时 rcedit 偶尔会静默失败，所以分两步走，并且最后做校验
  execFileSync(rcedit, args.slice(0, 3), { stdio: 'inherit' });
  execFileSync(rcedit, [exePath, ...args.slice(3)], { stdio: 'inherit' });

  if (!iconEmbedded()) {
    console.error('rcedit 报告成功，但 exe 里找不到图标数据 —— 图标没有真正写入');
    process.exit(1);
  }
  const size = fs.statSync(exePath).size;
  console.log(`已写入图标与版本信息：${path.basename(exePath)}（${(size / 1048576).toFixed(1)} MB）`);
} catch (e) {
  console.error('rcedit 调用失败：', e.message);
  process.exit(1);
}
