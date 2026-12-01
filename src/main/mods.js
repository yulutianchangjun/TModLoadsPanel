'use strict';
/**
 * 模组扫描与管理。
 *
 * 关键事实（踩过坑）：
 * 创意工坊订阅的 mod 不在存档目录里。它们在这里：
 *   <Steam 库>\steamapps\workshop\content\1281930\<发布ID>\<tML大版本>\<内部名>.tmod
 * 同一个 mod 往往有好几个版本目录（2022.9 / 2025.10 / 2026.9），
 * 每个目录是该 mod 针对某个 tModLoader 大版本编译的产物，必须挑对目，否则加载会失败。
 *
 * 开关状态存在 <存档>\Mods\enabled.json，由 tModLoader 自己和面板共同维护。
 */
const fs = require('fs');
const path = require('path');
const detect = require('./detect');

const WORKSHOP_APPID = '1281930';

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const statSafe = (p) => {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
};

/** "2026.9" → 202609，用来比较版本目录新旧 */
function versionNum(v) {
  const m = String(v || '').match(/^(\d{4})\.(\d+)$/);
  return m ? Number(m[1]) * 100 + Number(m[2]) : 0;
}

/** 创意工坊根目录（每个 Steam 库里可能各有一个） */
function workshopRoots(libs) {
  return libs
    .map((lib) => path.join(lib, 'steamapps', 'workshop', 'content', WORKSHOP_APPID))
    .filter(isDir);
}

/**
 * 在一个工坊条目目录里挑版本子目录。
 * 优先取「不高于当前 tML 版本的最高版」；都对不上时退回最高版。
 */
function pickBuildDir(itemDir, tmlVersion) {
  let entries = [];
  try {
    entries = fs.readdirSync(itemDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const builds = entries
    .filter((e) => e.isDirectory() && /^\d{4}\.\d+$/.test(e.name))
    .map((e) => ({ name: e.name, num: versionNum(e.name) }))
    .sort((a, b) => b.num - a.num);
  if (!builds.length) return null;

  const target = versionNum(tmlVersion);
  if (target) {
    const fit = builds.find((b) => b.num <= target);
    if (fit) return fit.name;
  }
  return builds[0].name;
}

function findTmodIn(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const hit = entries.find((e) => e.isFile() && e.name.toLowerCase().endsWith('.tmod'));
  return hit ? path.join(dir, hit.name) : null;
}

function readEnabled(saveDir) {
  const file = path.join(saveDir || '', 'Mods', 'enabled.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === 'string' && x.trim());
  } catch {
    /* 文件不存在或损坏都当空 */
  }
  return [];
}

function writeEnabled(saveDir, list) {
  const dir = path.join(saveDir, 'Mods');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'enabled.json');
  const tmp = `${file}.tmp`;
  const unique = [...new Set(list.filter(Boolean))];
  fs.writeFileSync(tmp, JSON.stringify(unique, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return unique;
}

/**
 * 全量扫描。tmlVersion 用来挑构建版本；不知道就传空，会退到最高版。
 */
function scan({ saveDir, tmlVersion } = {}) {
  const libs = detect.findAllSteamLibraries();
  const roots = workshopRoots(libs);
  const enabledList = readEnabled(saveDir);
  const enabledSet = new Set(enabledList);

  const byName = new Map();

  /* ------------------------------------------------------ 创意工坊 mod */
  for (const root of roots) {
    let items = [];
    try {
      items = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      continue;
    }
    for (const item of items) {
      const itemDir = path.join(root, item.name);
      const buildDir = pickBuildDir(itemDir, tmlVersion);
      if (!buildDir) continue;
      const file = findTmodIn(path.join(itemDir, buildDir));
      if (!file) continue;

      const st = statSafe(file);
      const name = path.basename(file, '.tmod');
      // 所有可用版本，给界面做「这个 mod 有几个版本」的说明
      const builds = fs
        .readdirSync(itemDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && /^\d{4}\.\d+$/.test(e.name))
        .map((e) => e.name)
        .sort((a, b) => versionNum(b) - versionNum(a));

      const prev = byName.get(name);
      // 同一个 mod 可能被多个库同时收录，保留文件更大的那个（通常是完整版）
      if (prev && prev.size >= (st ? st.size : 0)) continue;

      byName.set(name, {
        name,
        file,
        source: 'workshop',
        sourceLabel: '创意工坊',
        workshopId: item.name,
        buildVersion: buildDir,
        builds,
        size: st ? st.size : 0,
        modified: st ? st.mtimeMs : 0,
        enabled: enabledSet.has(name),
        itemDir,
      });
    }
  }

  /* ---------------------------------------------------------- 本地 mod */
  const localDir = path.join(saveDir || '', 'Mods');
  let localEntries = [];
  try {
    localEntries = fs.readdirSync(localDir, { withFileTypes: true });
  } catch {
    /* 目录不存在 */
  }
  for (const e of localEntries) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.tmod')) continue;
    const file = path.join(localDir, e.name);
    const st = statSafe(file);
    const name = path.basename(e.name, '.tmod');
    const prev = byName.get(name);
    // 本地文件优先保留（用户手工放进来的就是最终要加载的）
    if (prev && prev.source === 'local') continue;
    byName.set(name, {
      name,
      file,
      source: 'local',
      sourceLabel: '本地',
      workshopId: '',
      buildVersion: '',
      builds: [],
      size: st ? st.size : 0,
      modified: st ? st.mtimeMs : 0,
      enabled: enabledSet.has(name),
      itemDir: localDir,
      shadowedWorkshopId: prev ? prev.workshopId : '',
    });
  }

  const mods = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));

  // enabled.json 里可能有已经卸载的 mod，单独列出来让用户知道可以清掉
  const orphans = enabledList.filter((n) => !byName.has(n));

  return {
    mods,
    enabled: enabledList,
    orphans,
    roots: roots.map((r) => ({ dir: r })),
    localDir,
    enabledFile: path.join(localDir, 'enabled.json'),
    tmlVersion: tmlVersion || '',
    workshopCount: mods.filter((m) => m.source === 'workshop').length,
    enabledCount: mods.filter((m) => m.enabled).length,
  };
}

function setEnabled(saveDir, name, on) {
  const list = readEnabled(saveDir);
  const set = new Set(list);
  if (on) set.add(name);
  else set.delete(name);
  // 保持原有顺序，新增的追加到末尾
  const next = list.filter((n) => set.has(n));
  for (const n of set) if (!next.includes(n)) next.push(n);
  return writeEnabled(saveDir, next);
}

function setAllEnabled(saveDir, names, on) {
  const list = readEnabled(saveDir);
  const set = new Set(list);
  for (const n of names) {
    if (on) set.add(n);
    else set.delete(n);
  }
  const next = list.filter((n) => set.has(n));
  for (const n of set) if (!next.includes(n)) next.push(n);
  return writeEnabled(saveDir, next);
}

/** 把 enabled.json 里已不存在的条目清掉 */
function pruneOrphans(saveDir) {
  const info = scan({ saveDir });
  const alive = new Set(info.mods.map((m) => m.name));
  const kept = readEnabled(saveDir).filter((n) => alive.has(n));
  return writeEnabled(saveDir, kept);
}

/**
 * 启动服务端前，把面板记着的「期望启用列表」重新写回 enabled.json。
 *
 * 为什么需要这一步：tModLoader 启动时会拿 enabled.json 和自己能加载的 mod 对账，
 * 加载不了的条目会被它直接从文件里删掉。用户勾了八个、其中一个版本不兼容，
 * 下次就只剩七个 —— 再下次可能一个都不剩，于是「每次都得手动重新启用」。
 * 面板自己记一份，每次开服前还原，用户的选择就不会被悄悄抹掉。
 */
function applyDesired(saveDir, desired, availableNames) {
  const want = Array.isArray(desired) ? desired.filter(Boolean) : [];
  if (!want.length) return readEnabled(saveDir);
  const alive = new Set(availableNames && availableNames.length ? availableNames : scan({ saveDir }).mods.map((m) => m.name));
  const list = want.filter((n) => alive.has(n));
  return writeEnabled(saveDir, list);
}

module.exports = {
  scan,
  setEnabled,
  setAllEnabled,
  pruneOrphans,
  applyDesired,
  readEnabled,
  writeEnabled,
  WORKSHOP_APPID,
  versionNum,
};
