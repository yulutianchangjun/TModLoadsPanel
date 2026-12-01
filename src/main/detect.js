'use strict';
/**
 * 环境探测。原则：不写死任何绝对路径。
 * 一切从 Steam 注册表 / VDF 清单 / 已知的 OS 目录变量推导，推导不出来就交给用户手选。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const isWin = process.platform === 'win32';

/** reg.exe / 控制台输出在中文系统上多是 GBK，按 GBK 解一次，失败退回 utf8 */
function decodeBuf(buf) {
  if (!Buffer.isBuffer(buf)) return String(buf || '');
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

let regDisabled = false;

function regQuery(key, value) {
  if (!isWin || regDisabled) return null;
  try {
    const out = execFileSync('reg', ['query', key, '/v', value], {
      encoding: 'buffer',
      windowsHide: true,
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const text = decodeBuf(out);
    const m = text.match(new RegExp(`${value}\\s+REG_\\w+\\s+(.+)`, 'i'));
    return m ? m[1].trim() : null;
  } catch (e) {
    // 组策略或安全软件可能禁用 reg.exe，失败一次就不再试，避免每次探测都卡一下
    if (e?.code === 'EPERM' || e?.code === 'EACCES' || e?.code === 'ENOENT') regDisabled = true;
    return null;
  }
}

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- Steam */

/** 从 registry 找 Steam 安装目录 */
function steamRoot() {
  if (!isWin) return null;
  const keys = [
    ['HKCU\\Software\\Valve\\Steam', 'SteamPath'],
    ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'],
    ['HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'],
  ];
  for (const [k, v] of keys) {
    const found = regQuery(k, v);
    if (found && isDir(found)) return path.normalize(found);
  }
  return null;
}

/** libraryfolders.vdf 里所有库根目录（Steam 库可能在任意盘） */
function steamLibraries(root) {
  const libs = new Set();
  if (root) libs.add(root);
  if (!root) return [...libs];
  const vdf = path.join(root, 'steamapps', 'libraryfolders.vdf');
  if (!exists(vdf)) return [...libs];
  try {
    const raw = fs.readFileSync(vdf, 'utf8');
    // 新格式: "path"  "D:\\SteamLibrary"  ；旧格式是纯数字键 + 路径
    const re = /"path"\s+"([^"]+)"/g;
    let m;
    while ((m = re.exec(raw))) libs.add(path.normalize(m[1].replace(/\\\\/g, '\\')));
    // 旧版: "1"  "D:\\Games\\Steam"
    const reOld = /"\d+"\s+"([A-Za-z]:[^"]+)"/g;
    while ((m = reOld.exec(raw))) libs.add(path.normalize(m[1].replace(/\\\\/g, '\\')));
  } catch {
    /* 读不到就算了 */
  }
  return [...libs];
}

/* 盘符探测：不依赖 reg.exe / wmic / powershell，直接问文件系统 */
function driveRoots() {
  if (!isWin) return ['/'];
  const roots = [];
  for (let code = 67; code <= 90; code += 1) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      fs.accessSync(root);
      roots.push(root);
    } catch {
      /* 没有这个盘或不可访问 */
    }
  }
  return roots;
}

let libCache = { at: 0, list: [] };

/**
 * 找出这台机器上所有 Steam 库根目录。
 * 四条路并行：注册表、环境变量、系统标准位置、逐盘扫一级目录。
 * 全部都失败时返回空数组，交给用户手选 —— 不猜、不写死。
 */
function findAllSteamLibraries() {
  if (Date.now() - libCache.at < 60_000 && libCache.list.length) return libCache.list;

  const found = new Set();

  const reg = steamRoot();
  if (reg) found.add(reg);

  for (const key of ['STEAM_PATH', 'STEAMPATH', 'SteamPath']) {
    if (process.env[key] && isDir(process.env[key])) found.add(path.normalize(process.env[key]));
  }

  // 系统标准安装位置（属于操作系统约定，不是某个用户的数据）
  for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, 'C:\\Program Files (x86)', 'C:\\Program Files']) {
    if (!base) continue;
    const p = path.join(base, 'Steam');
    if (isDir(path.join(p, 'steamapps'))) found.add(path.normalize(p));
  }

  // 逐盘扫一级目录：任何目录下带 steamapps 的就是 Steam 库（E:\steam 这种自定义位置就靠这一步）
  for (const root of driveRoots()) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = path.join(root, e.name);
      if (isDir(path.join(dir, 'steamapps'))) found.add(path.normalize(dir));
      // 再下一层，覆盖 E:\Games\Steam 这类
      let sub = [];
      try {
        sub = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const s of sub) {
        if (!s.isDirectory()) continue;
        const sd = path.join(dir, s.name);
        if (isDir(path.join(sd, 'steamapps'))) found.add(path.normalize(sd));
      }
    }
  }

  const list = [...found];
  libCache = { at: Date.now(), list };
  return list;
}

/** 读取 appmanifest_1281930.acf（tModLoader 的 appid）拿真实安装目录名 */
function manifestInstallDir(libRoot) {
  const acf = path.join(libRoot, 'steamapps', 'appmanifest_1281930.acf');
  if (!exists(acf)) return null;
  try {
    const raw = fs.readFileSync(acf, 'utf8');
    const m = raw.match(/"installdir"\s+"([^"]+)"/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** 校验一个目录是不是可用的 tModLoader 安装 */
function inspectInstall(dir, source) {
  if (!dir || !isDir(dir)) return null;
  const dll = path.join(dir, 'tModLoader.dll');
  if (!exists(dll)) return null;
  const bundled = path.join(dir, 'dotnet', isWin ? 'dotnet.exe' : 'dotnet');
  const hasBundled = exists(bundled);
  return {
    dir,
    source,
    dll,
    runtime: hasBundled ? bundled : 'dotnet',
    bundledRuntime: hasBundled,
    // 服务端入口（仅作展示，实际直连 dotnet 启动）
    hasServerScript: exists(path.join(dir, 'start-tModLoaderServer.bat')),
    version: readInstallVersion(dir),
  };
}

function readInstallVersion(dir) {
  try {
    const p = path.join(dir, 'tModLoader.version') || '';
    if (exists(p)) return fs.readFileSync(p, 'utf8').trim();
  } catch {
    /* ignore */
  }
  // 退而求次：RecentGitHubCommits.txt 里带版本行
  try {
    const p = path.join(dir, 'RecentGitHubCommits.txt');
    if (exists(p)) {
      const first = fs.readFileSync(p, 'utf8').split(/\r?\n/)[0] || '';
      const m = first.match(/v?\d{4}\.\d+(\.\d+)+/);
      if (m) return m[0];
    }
  } catch {
    /* ignore */
  }
  return '';
}

/* --------------------------------------------------------------- 存档目录 */

/** 系统「文档」真实位置（可能被重定向到 OneDrive 或别的盘） */
function documentsDir() {
  if (isWin) {
    const personal = regQuery(
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
      'Personal'
    );
    if (personal) {
      const expanded = personal.replace(/%([^%]+)%/g, (_, name) => process.env[name] || '');
      if (isDir(expanded)) return path.normalize(expanded);
    }
  }
  const home = os.homedir();
  const guesses = [path.join(home, 'Documents'), path.join(home, 'OneDrive', 'Documents'), path.join(home, '文档')];
  return guesses.find(isDir) || path.join(home, 'Documents');
}

function inspectSave(dir, source) {
  if (!dir || !isDir(dir)) return null;
  const worlds = path.join(dir, 'Worlds');
  const mods = path.join(dir, 'Mods');
  const hasWorlds = isDir(worlds);
  const hasMods = isDir(mods);
  if (!hasWorlds && !hasMods) return null;
  let worldCount = 0;
  if (hasWorlds) {
    try {
      worldCount = fs.readdirSync(worlds).filter((f) => f.toLowerCase().endsWith('.wld')).length;
    } catch {
      /* ignore */
    }
  }
  let modCount = 0;
  if (hasMods) {
    try {
      modCount = fs.readdirSync(mods).filter((f) => f.toLowerCase().endsWith('.tmod')).length;
    } catch {
      /* ignore */
    }
  }
  return { dir, source, worlds, mods, hasWorlds, hasMods, worldCount, modCount };
}

/* --------------------------------------------------------------- 世界扫描 */

function readDirSafe(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function statSafe(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

/**
 * 世界文件头 4 字节是小端 int32 的世界格式版本。
 * 版本必须与服务端内置的 Terraria 版本匹配，否则服务端会静默回退到「选择世界」菜单。
 * 这是面板必须提前告知用户的事 —— 否则用户只会看到"点了启动但没反应"。
 */
const WORLD_FORMATS = [
  { min: 330, label: '1.4.5 及以上' },
  { min: 329, label: '1.4.5' },
  { min: 279, label: '1.4.4.x' },
  { min: 242, label: '1.4.3.x' },
  { min: 230, label: '1.4.2.x' },
  { min: 194, label: '1.4.1.x' },
  { min: 186, label: '1.4.0.x' },
  { min: 0, label: '1.3 及更早' },
];

function readWorldFormat(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4);
    const n = fs.readSync(fd, buf, 0, 4, 0);
    if (n < 4) return null;
    return buf.readInt32LE(0);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function worldFormatLabel(format) {
  if (!format) return '';
  const hit = WORLD_FORMATS.find((f) => format >= f.min);
  return hit ? hit.label : '';
}

/** 某个 Terraria 版本能读的最高世界格式。判断不出就返回 null，不做结论。 */
function maxWorldFormatFor(terrariaVersion) {
  const m = String(terrariaVersion || '').match(/^1\.4\.(\d+)/);
  if (!m) return null;
  const minor = Number(m[1]);
  if (minor >= 5) return 330;
  if (minor >= 4) return 279;
  if (minor === 3) return 242;
  if (minor === 2) return 230;
  if (minor === 1) return 194;
  return 186;
}

function scanWorlds(saveDir) {
  if (!saveDir) return [];
  const worldsDir = path.join(saveDir, 'Worlds');
  const entries = readDirSafe(worldsDir);
  const byBase = new Map();

  for (const e of entries) {
    if (!e.isFile()) continue;
    const name = e.name;
    const lower = name.toLowerCase();
    if (!lower.endsWith('.wld')) continue;
    const full = path.join(worldsDir, name);
    const st = statSafe(full);
    const base = name.slice(0, -4);
    const format = readWorldFormat(full);
    byBase.set(base, {
      name: base,
      file: full,
      size: st ? st.size : 0,
      modified: st ? st.mtimeMs : 0,
      format,
      formatLabel: worldFormatLabel(format),
    });
  }

  // 关联 tModLoader 的世界附属文件与回滚备份
  for (const w of byBase.values()) {
    const twld = path.join(worldsDir, `${w.name}.twld`);
    const bak = path.join(worldsDir, `${w.name}.wld.bak`);
    w.hasTmodData = exists(twld);
    w.hasBackup = exists(bak);
    if (w.hasBackup) {
      const st = statSafe(bak);
      w.backupModified = st ? st.mtimeMs : 0;
    }
  }

  return [...byBase.values()].sort((a, b) => b.modified - a.modified);
}

/** tModLoader 自己产生的滚动回滚包 Worlds/Backups/*.zip */
function scanGameBackups(saveDir) {
  const dir = path.join(saveDir || '', 'Worlds', 'Backups');
  return readDirSafe(dir)
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.zip'))
    .map((e) => {
      const st = statSafe(path.join(dir, e.name));
      return { name: e.name, path: path.join(dir, e.name), size: st ? st.size : 0, modified: st ? st.mtimeMs : 0 };
    })
    .sort((a, b) => b.modified - a.modified);
}

/* --------------------------------------------------------------- 模组扫描 */

function scanMods(saveDir) {
  if (!saveDir) return { mods: [], enabled: [], modpacks: [] };
  const modsDir = path.join(saveDir, 'Mods');
  const entries = readDirSafe(modsDir);

  let enabled = [];
  const enabledFile = path.join(modsDir, 'enabled.json');
  if (exists(enabledFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(enabledFile, 'utf8'));
      if (Array.isArray(parsed)) enabled = parsed.filter((x) => typeof x === 'string');
    } catch {
      /* 损坏就当空 */
    }
  }
  const enabledSet = new Set(enabled);

  const mods = entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.tmod'))
    .map((e) => {
      const full = path.join(modsDir, e.name);
      const st = statSafe(full);
      const name = e.name.replace(/\.tmod$/i, '');
      return {
        name,
        file: full,
        size: st ? st.size : 0,
        modified: st ? st.mtimeMs : 0,
        enabled: enabledSet.has(name),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));

  // 模组包：Mods/ModPacks/*.json（不同版本目录名可能是 ModPacks）
  const packDirs = ['ModPacks', 'Modpacks', 'ModPack'].map((d) => path.join(modsDir, d));
  const modpacks = [];
  for (const d of packDirs) {
    for (const e of readDirSafe(d)) {
      if (!e.isFile() || !e.name.toLowerCase().endsWith('.json')) continue;
      const full = path.join(d, e.name);
      const st = statSafe(full);
      modpacks.push({ name: e.name.replace(/\.json$/i, ''), file: full, modified: st ? st.mtimeMs : 0 });
    }
  }

  return { mods, enabled, modpacks };
}

/* ---------------------------------------------------------------- 汇总 */

function probeInstallCandidates() {
  const found = [];
  const seen = new Set();
  const push = (dir, source) => {
    const info = inspectInstall(dir, source);
    if (!info) return;
    const key = path.resolve(info.dir).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(info);
  };

  for (const lib of findAllSteamLibraries()) {
    // 1) 先看 appmanifest 里记录的真实目录名（用户可能改过安装目录）
    const installdir = manifestInstallDir(lib);
    if (installdir) push(path.join(lib, 'steamapps', 'common', installdir), 'Steam 清单');
    // 2) 再走常规位置
    push(path.join(lib, 'steamapps', 'common', 'tModLoader'), 'Steam 库');
    // 3) VDF 里登记的其他库
    for (const other of steamLibraries(lib)) {
      const od = manifestInstallDir(other);
      if (od) push(path.join(other, 'steamapps', 'common', od), 'Steam 清单');
      push(path.join(other, 'steamapps', 'common', 'tModLoader'), 'Steam 库');
    }
  }

  // 环境变量里显式指定的（用户可自行设置，不算写死）
  for (const envKey of ['TMODLOADER_DIR', 'TMODLOADER_HOME']) {
    if (process.env[envKey]) push(process.env[envKey], `环境变量 ${envKey}`);
  }

  return found;
}

function probeSaveCandidates() {
  const found = [];
  const seen = new Set();
  const push = (dir, source) => {
    const info = inspectSave(dir, source);
    if (!info) return;
    const key = path.resolve(info.dir).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(info);
  };

  const docs = documentsDir();
  push(path.join(docs, 'My Games', 'Terraria', 'tModLoader'), '系统文档目录');
  // 原版存档：可从这里导入世界
  push(path.join(docs, 'My Games', 'Terraria'), '原版存档');

  const home = os.homedir();
  push(path.join(home, 'OneDrive', 'Documents', 'My Games', 'Terraria', 'tModLoader'), 'OneDrive');

  // 安装目录旁边有时会有 savedirectory
  for (const inst of probeInstallCandidates()) {
    push(path.join(inst.dir, 'savedirectory'), '安装目录内');
  }

  return found.filter((s) => s.hasWorlds || s.hasMods);
}

module.exports = {
  steamRoot,
  steamLibraries,
  findAllSteamLibraries,
  driveRoots,
  documentsDir,
  inspectInstall,
  inspectSave,
  probeInstallCandidates,
  probeSaveCandidates,
  scanWorlds,
  scanGameBackups,
  scanMods,
  readWorldFormat,
  worldFormatLabel,
  maxWorldFormatFor,
  WORLD_FORMATS,
  exists,
  isDir,
};
