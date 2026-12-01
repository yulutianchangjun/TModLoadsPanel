'use strict';
/**
 * 配置读写。落在 userData/config.json，第一次启动写入可用的默认值。
 * 所有路径默认空字符串 —— 空表示"由探测引擎决定"，从不写死。
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const DEFAULTS = {
  paths: {
    installDir: '',
    saveDir: '',
    // 上次跑起来的 tModLoader 版本，用来挑工坊 mod 的构建目录
    tmlVersion: '',
  },
  server: {
    world: '',
    port: 7777,
    maxPlayers: 8,
    password: '',
    motd: '',
    secure: false,
    upnp: true,
    steam: false,
    language: 'en-US',
    priority: 'high',
    modpack: '',
  },
  behavior: {
    autoRestart: true,
    maxRestarts: 6,
    restartWindowMin: 15,
    autoSaveMin: 10,
    autoStartOnLaunch: false,
    startWithWindows: false,
    scheduleRestartEnabled: false,
    scheduleRestartHours: 6,
    keepAwake: true,
  },
  // 面板自己的"期望启用"名单。tModLoader 会删掉加载失败的条目，
  // 有这份副本才能在每次开服前把用户的选择还原回去。
  mods: {
    desired: [],
  },
  backup: {
    enabled: true,
    intervalMin: 30,
    keep: 10,
  },
  ui: {
    lastView: 'overview',
  },
};

let cache = null;
let file = null;

function configPath() {
  if (!file) file = path.join(app.getPath('userData'), 'config.json');
  return file;
}

function deepMerge(base, patch) {
  if (patch === null || patch === undefined) return base;
  if (typeof base !== 'object' || base === null || Array.isArray(base)) return patch;
  const out = { ...base };
  for (const k of Object.keys(patch)) {
    out[k] = k in base ? deepMerge(base[k], patch[k]) : patch[k];
  }
  return out;
}

function load() {
  if (cache) return cache;
  try {
    const raw = fs.readFileSync(configPath(), 'utf8');
    // 与默认值合并，避免旧配置缺字段导致读取处报错
    cache = deepMerge(DEFAULTS, JSON.parse(raw));
  } catch {
    cache = structuredClone(DEFAULTS);
  }
  return cache;
}

function save(patch) {
  const cur = load();
  cache = patch ? deepMerge(cur, patch) : cur;
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  // 先写临时文件再改名，避免断电写坏配置
  const tmp = `${configPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
  fs.renameSync(tmp, configPath());
  return cache;
}

function get(keyPath, fallback) {
  const parts = keyPath.split('.');
  let cur = load();
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return fallback;
    cur = cur[p];
  }
  return cur === undefined ? fallback : cur;
}

module.exports = { load, save, get, configPath, DEFAULTS };
