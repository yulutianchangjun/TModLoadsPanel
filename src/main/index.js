'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, powerSaveBlocker, screen, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');

const config = require('./config');
const detect = require('./detect');
const net = require('./network');
const modsApi = require('./mods');
const worldsApi = require('./worlds');
const { ServerManager, nowStamp } = require('./server');
const { BackupManager } = require('./backup');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let win = null;
let tray = null;
let keepAwakeBlocker = null;
let quitting = false;

/* --------------------------------------------------------------- 路径解析 */

function resolvedPaths() {
  const s = config.load();
  const installs = detect.probeInstallCandidates();
  const saves = detect.probeSaveCandidates();
  const installDir = s.paths.installDir && detect.exists(s.paths.installDir)
    ? s.paths.installDir
    : installs[0]?.dir || '';
  const saveDir = s.paths.saveDir && detect.exists(s.paths.saveDir) ? s.paths.saveDir : saves[0]?.dir || '';
  return { installDir, saveDir };
}

const backups = new BackupManager(() => path.join(app.getPath('userData'), 'backups'));

const server = new ServerManager({
  getConfig: () => config.load(),
  paths: resolvedPaths,
  configPath: () => path.join(app.getPath('userData'), 'runtime'),
});

/* ------------------------------------------------------------------ 事件 */

function broadcast(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

server.on('state', (snap) => {
  broadcast('server:state', snap);
  // 记住这次跑起来的 tML 版本，下次扫工坊 mod 才知道该挑哪个构建目录
  if (snap.state === 'running' && snap.versions?.tml && config.get('paths.tmlVersion') !== snap.versions.tml) {
    config.save({ paths: { tmlVersion: snap.versions.tml } });
  }
  updateTray();
  syncKeepAwake();
});
server.on('log', (line) => broadcast('server:log', line));
server.on('players', (list) => broadcast('server:players', list));
server.on('progress', (p) => broadcast('server:progress', p));
server.on('blocked', (info) => broadcast('server:blocked', info));
server.on('cmd', (cmd) => broadcast('server:cmd', cmd));

server.on('exited', async ({ intentional }) => {
  updateTray();
  if (!intentional && server.shouldRestartAfterCrash()) {
    broadcast('server:notice', { tone: 'warn', text: '服务端异常退出，正在自动重新拉起' });
    try {
      await startServer(lastJob);
    } catch (e) {
      broadcast('server:notice', { tone: 'err', text: `重新拉起失败：${e.message}` });
    }
  }
});

let lastJob = null;

/* ------------------------------------------------------------ 自动快照 */

let backupTimer = null;
const lastBackupAt = new Map();

function startBackupScheduler() {
  if (backupTimer) clearInterval(backupTimer);
  // 每分钟看一下该不该拍，比按精确间隔算 nextRun 简单，也不怕系统休眠跳点
  backupTimer = setInterval(() => {
    try {
      const s = config.load();
      if (!s.backup?.enabled) return;
      if (!server.isAlive()) return;
      const name = server.world || s.server.world;
      if (!name) return;
      const interval = Math.max(1, Number(s.backup.intervalMin) || 30) * 60 * 1000;
      const last = lastBackupAt.get(name) || 0;
      if (Date.now() - last < interval) return;
      const file = path.join(resolvedPaths().saveDir, 'Worlds', `${name}.wld`);
      if (!fs.existsSync(file)) return;
      backups.create(file, name, { keep: s.backup.keep, reason: 'auto' });
      lastBackupAt.set(name, Date.now());
      broadcast('server:notice', { tone: 'ok', text: `已自动快照 ${name}` });
    } catch (e) {
      broadcast('server:notice', { tone: 'err', text: `自动快照失败：${e.message}` });
    }
  }, 60 * 1000);
}

/* -------------------------------------------------------------- 启动逻辑 */

function buildJob(payload = {}) {
  const s = config.load();
  const save = resolvedPaths().saveDir;
  const worldName = payload.world || s.server.world;
  if (!worldName) throw new Error('还没有选择要开的世界');
  const worldFile = payload.worldFile || path.join(save, 'Worlds', `${worldName}.wld`);
  if (!fs.existsSync(worldFile)) throw new Error(`世界文件不存在：${worldFile}`);

  return {
    worldName,
    worldFile,
    port: Number(payload.port || s.server.port) || 7777,
    maxPlayers: Number(payload.maxPlayers || s.server.maxPlayers) || 8,
    password: payload.password !== undefined ? payload.password : s.server.password,
    motd: payload.motd !== undefined ? payload.motd : s.server.motd,
    secure: payload.secure !== undefined ? payload.secure : s.server.secure,
    upnp: payload.upnp !== undefined ? payload.upnp : s.server.upnp,
    steam: payload.steam !== undefined ? payload.steam : s.server.steam,
    language: 'en-US',
    priority: s.server.priority,
  };
}

async function startServer(payload) {
  const job = buildJob(payload);
  lastJob = payload;

  // 世界格式高于服务端能读的版本时，提前拦下：否则服务端会停在选择菜单上，用户只看到"点了没反应"
  const known = server.serverVersions.terraria;
  const fmt = detect.readWorldFormat(job.worldFile);
  const max = detect.maxWorldFormatFor(known);
  if (fmt && max && fmt > max) {
    throw new Error(
      `这个世界是 ${detect.worldFormatLabel(fmt)} 格式（v${fmt}），比服务端内置的 Terraria ${known} 新，服务端读不了。换一个世界，或者在对应版本的游戏里把世界另存为旧格式。`
    );
  }

  // 端口被占时先拦下来，否则等服务端报错，用户根本不知道发生了什么
  const check = await net.portFree(job.port);
  if (!check.free) {
    throw new Error(`端口 ${job.port} 已被占用，换一个端口或先关掉占用的程序`);
  }

  // 开服前把用户勾选的模组名单重新写回 enabled.json：
  // tModLoader 会删掉加载失败的条目，不还原的话用户的勾选会一次次被抹掉
  const { saveDir } = resolvedPaths();
  const desired = config.get('mods.desired', []);
  if (saveDir && Array.isArray(desired) && desired.length) {
    const applied = modsApi.applyDesired(saveDir, desired);
    server.log('sys', `已启用 ${applied.length} 个模组：${applied.join('、')}`);
  }

  return server.start(job);
}

/* ------------------------------------------------------------------- IPC */

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });
}

handle('app:bootstrap', () => {
  const installs = detect.probeInstallCandidates();
  const saves = detect.probeSaveCandidates();
  const { installDir, saveDir } = resolvedPaths();
  return {
    config: config.load(),
    configFile: config.configPath(),
    paths: { installDir, saveDir },
    installs,
    saves,
    steamRoot: detect.steamRoot(),
    documents: detect.documentsDir(),
    server: server.snapshot(),
    log: server.getLines(250),
    version: { app: app.getVersion(), electron: process.versions.electron, node: process.versions.node },
    autoLaunch: app.getLoginItemSettings().openAtLogin,
  };
});

handle('env:scan', () => ({
  installs: detect.probeInstallCandidates(),
  saves: detect.probeSaveCandidates(),
  paths: resolvedPaths(),
}));

handle('env:pickInstall', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择 tModLoader 安装目录',
    properties: ['openDirectory'],
    message: '选中包含 tModLoader.dll 的那一层目录',
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const dir = res.filePaths[0];
  const info = detect.inspectInstall(dir, '手动指定');
  if (!info) throw new Error('这个目录里没有 tModLoader.dll，请选 tModLoader 的安装根目录');
  config.save({ paths: { installDir: info.dir } });
  return info;
});

handle('env:pickSave', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择存档目录',
    properties: ['openDirectory'],
    message: '包含 Worlds 或 Mods 子目录的那一层',
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const dir = res.filePaths[0];
  const info = detect.inspectSave(dir, '手动指定');
  if (!info) throw new Error('这个目录下既没有 Worlds 也没有 Mods，不像是存档目录');
  config.save({ paths: { saveDir: info.dir } });
  const s = config.load();
  if (s.server.world) {
    const still = detect.scanWorlds(info.dir).some((w) => w.name === s.server.world);
    if (!still) config.save({ server: { world: '' } });
  }
  return info;
});

handle('env:setPath', ({ kind, dir }) => {
  if (kind === 'install') {
    const info = detect.inspectInstall(dir, '手动指定');
    if (!info) throw new Error('目录无效：缺少 tModLoader.dll');
    config.save({ paths: { installDir: info.dir } });
    return info;
  }
  const info = detect.inspectSave(dir, '手动指定');
  if (!info) throw new Error('目录无效：缺少 Worlds / Mods');
  config.save({ paths: { saveDir: info.dir } });
  return info;
});

handle('data:worlds', () => {
  const { saveDir } = resolvedPaths();

  const worlds = detect.scanWorlds(saveDir);
  const s = config.load();
  // 服务端内置的泰拉瑞亚版本决定它能读的世界格式
  return { worlds, selected: s.server.world, saveDir };
});

handle('data:mods', () => {
  const { saveDir } = resolvedPaths();
  const desired = config.get('mods.desired', []);
  let info = modsApi.scan({ saveDir, tmlVersion: currentTmlVersion() });

  // tModLoader 启动时会把它加载不了的条目从 enabled.json 里直接删掉，
  // 用户勾选的名单存在面板这边。两边对不上就合并还原 —— 既保住面板里的选择，
  // 也保住用户进游戏后又手动开的那些。不然就会出现「每次都得重新启用」。
  if (Array.isArray(desired) && (desired.length || info.enabled.length)) {
    const merged = [...new Set([...desired, ...info.enabled])];
    const lost = desired.filter((n) => !info.enabled.includes(n));
    const sameSet =
      merged.length === info.enabled.length && merged.every((n) => info.enabled.includes(n));
    if (!sameSet) {
      modsApi.writeEnabled(saveDir, merged);
      info = modsApi.scan({ saveDir, tmlVersion: currentTmlVersion() });
      info.restored = lost.length;
    }
    // 头一次用面板时 desired 是空的，把游戏里的现状收编成面板的选择
    const desiredSame =
      merged.length === desired.length && merged.every((n) => desired.includes(n));
    if (!desiredSame) config.save({ mods: { desired: merged } });
  }
  return info;
});

/** tML 版本决定工坊 mod 该用哪个构建目录；跑过一次之后缓存下来，扫描时不用再猜 */
function currentTmlVersion() {
  return server.snapshot().versions.tml || config.get('paths.tmlVersion', '');
}

handle('mods:setEnabled', ({ name, enabled }) => {
  const { saveDir } = resolvedPaths();
  if (!saveDir) throw new Error('还没有指定存档目录');
  const list = modsApi.setEnabled(saveDir, name, Boolean(enabled));
  config.save({ mods: { desired: list } });
  return modsApi.scan({ saveDir, tmlVersion: currentTmlVersion() });
});

handle('mods:setAll', ({ names, enabled }) => {
  const { saveDir } = resolvedPaths();
  if (!saveDir) throw new Error('还没有指定存档目录');
  if (!Array.isArray(names) || !names.length) throw new Error('没有可操作的模组');
  const list = modsApi.setAllEnabled(saveDir, names, Boolean(enabled));
  config.save({ mods: { desired: list } });
  return modsApi.scan({ saveDir, tmlVersion: currentTmlVersion() });
});

handle('mods:prune', () => {
  const { saveDir } = resolvedPaths();
  const list = modsApi.pruneOrphans(saveDir);
  config.save({ mods: { desired: list } });
  return modsApi.scan({ saveDir, tmlVersion: currentTmlVersion() });
});

/* ------------------------------------------------------------ 世界管理 */

handle('world:create', (opts) => {
  const { saveDir, installDir } = resolvedPaths();
  if (!saveDir) throw new Error('还没有指定存档目录');
  if (!installDir) throw new Error('还没有指定 tModLoader 安装目录');
  // 建图要占一个端口和一份内存，正在跑服务端的时候先拦下
  if (server.isAlive()) throw new Error('先停止当前服务端再建图，两套服务端同时跑会抢资源');

  const bus = worldsApi.create({ saveDir, installDir, runtimeDir: app.getPath('userData'), ...opts });
  bus.on('log', (line) => broadcast('world:create-log', line));
  bus.on('progress', (p) => broadcast('world:create-progress', p));
  bus.on('done', (info) => broadcast('world:create-done', info));
  bus.on('fail', (msg) => broadcast('world:create-fail', msg));
  return { started: true };
});

handle('world:rename', ({ oldName, newName }) => {
  const { saveDir } = resolvedPaths();
  if (server.isAlive()) throw new Error('先停止服务端再改世界名');
  const res = worldsApi.rename(saveDir, oldName, newName);
  const s = config.load();
  if (s.server.world === oldName) config.save({ server: { world: res.name } });
  return res;
});

handle('world:remove', ({ name }) => {
  const { saveDir } = resolvedPaths();
  if (server.isAlive()) throw new Error('先停止服务端再删除世界');
  const res = worldsApi.remove(saveDir, name);
  const s = config.load();
  if (s.server.world === name) config.save({ server: { world: '' } });
  return res;
});

handle('data:backups', () => ({ snapshots: backups.list(), game: detect.scanGameBackups(resolvedPaths().saveDir) }));

handle('config:save', (patch) => {
  const next = config.save(patch);
  if (patch.behavior && 'startWithWindows' in patch.behavior) {
    app.setLoginItemSettings({ openAtLogin: Boolean(patch.behavior.startWithWindows) });
  }
  syncKeepAwake();
  return next;
});

handle('server:start', (payload) => startServer(payload));
handle('server:stop', () => server.stop('manual'));

handle('server:restart', async () => {
  await server.stop('restart');
  await new Promise((r) => setTimeout(r, 900));
  return startServer(lastJob);
});

handle('server:command', (cmd) => server.command(String(cmd || '').trim()));
handle('server:say', (msg) => server.say(msg));
handle('server:kick', (p) => server.kick(p));
handle('server:ban', (p) => server.ban(p));
handle('server:save', () => server.save());
handle('server:snapshot', () => server.snapshot());
handle('server:lines', (limit) => server.getLines(limit || 300));

handle('backup:create', () => {
  const s = config.load();
  const { saveDir } = resolvedPaths();
  const name = s.server.world;
  if (!name) throw new Error('还没有选择世界');
  const file = path.join(saveDir, 'Worlds', `${name}.wld`);
  const info = backups.create(file, name, { keep: s.backup.keep, reason: 'manual' });
  return info;
});

handle('backup:restore', async (snapId) => {
  if (server.isAlive()) throw new Error('请先停止服务端再还原存档');
  const s = config.load();
  const { saveDir } = resolvedPaths();
  const snap = backups.list().find((x) => x.id === snapId);
  if (!snap) throw new Error('找不到这个快照');
  const file = path.join(saveDir, 'Worlds', `${snap.world}.wld`);
  return backups.restore(snap, file);
});

handle('backup:remove', (snapId) => {
  const snap = backups.list().find((x) => x.id === snapId);
  if (!snap) throw new Error('找不到这个快照');
  return { removed: backups.remove(snap) };
});

handle('net:info', async () => {
  const s = config.load();
  const [pub, port] = await Promise.all([net.publicIp(), net.portFree(server.port || s.server.port)]);
  return { lan: net.lanAddresses(), publicIp: pub, port, activePort: server.port || s.server.port };
});

handle('shell:open', (target) => shell.openPath(target));
handle('shell:reveal', (target) => {
  shell.showItemInFolder(target);
});

// 渲染层用 file:// 加载，不是安全上下文，navigator.clipboard 经常直接不可用，
// 所以复制统一走主进程的剪贴板
handle('clipboard:write', (text) => {
  clipboard.writeText(String(text ?? ''));
  return true;
});

handle('app:openConfigFolder', () => shell.openPath(app.getPath('userData')));
handle('app:openLogFolder', () => shell.openPath(path.join(app.getPath('userData'), 'logs')));
handle('app:autoLaunch', (on) => {
  app.setLoginItemSettings({ openAtLogin: Boolean(on) });
  config.save({ behavior: { startWithWindows: Boolean(on) } });
  return app.getLoginItemSettings().openAtLogin;
});
handle('app:quit', () => {
  quitting = true;
  app.quit();
});

/* ------------------------------------------------------------------ 窗口 */

function createWindow() {
  // 按可用工作区决定初始尺寸，别一上来就超出屏幕
  const { workAreaSize } = screen.getPrimaryDisplay();
  const width = Math.min(1360, Math.max(940, workAreaSize.width - 80));
  const height = Math.min(880, Math.max(640, workAreaSize.height - 80));

  win = new BrowserWindow({
    width,
    height,
    minWidth: 940,
    minHeight: 640,
    backgroundColor: '#14120f',
    show: false,
    title: 'TModLoads Panel',
    icon: path.join(__dirname, '../../build/icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());

  // 截图用：PANEL_SHOT=目录 时把每个视图的真实渲染抓成 PNG
  if (process.env.PANEL_SHOT) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const dir = process.env.PANEL_SHOT;
        try {
          fs.mkdirSync(dir, { recursive: true });
          for (const view of ['overview', 'worlds', 'mods', 'console', 'backups', 'settings']) {
            await win.webContents.executeJavaScript(
              `document.querySelector('[data-route="${view}"]').click(); new Promise(r => setTimeout(r, 700))`
            );
            await new Promise((r) => setTimeout(r, 700));
            const img = await win.webContents.capturePage();
            fs.writeFileSync(path.join(dir, `${view}.png`), img.toPNG());
            console.log('[shot]', view);
          }
        } catch (e) {
          console.log('[shot] failed', e.message);
        }
      }, Number(process.env.PANEL_SHOT_DELAY || 5000));
    });
  }

  // 排查布局用：PANEL_DEBUG=1 启动时把关键尺寸打到控制台
  if (process.env.PANEL_DEBUG) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const metrics = await win.webContents.executeJavaScript(`(async () => {
            document.querySelector('[data-route="settings"]').click();
            await new Promise((r) => setTimeout(r, 500));
            const view = document.querySelector('[data-view="settings"]');
            const f = view && view.querySelector('.form');
            const b = view && view.querySelector('.view-body');
            const input = view && view.querySelector('.path-row input');
            const btn = view && view.querySelector('.field-actions .btn');
            const box = (el) => (el ? (() => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), w: Math.round(r.width), right: Math.round(r.right) }; })() : null);
            return JSON.stringify({
              vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio,
              scrollW: document.documentElement.scrollWidth,
              form: box(f), formMax: f && getComputedStyle(f).maxWidth,
              body: box(b), input: box(input), btn: box(btn),
              gridCols: f && f.querySelector('.field') && getComputedStyle(f.querySelector('.field')).gridTemplateColumns,
            });
          })()`);
          console.log('[layout]', metrics);
        } catch (e) {
          console.log('[layout] failed', e.message);
        }
      }, 4000);
    });
  }

  // 关窗即收进托盘，服务端继续跑 —— 这正是"面板服"的意义
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (tray && !tray.isDestroyed()) {
      tray.displayBalloon?.({
        title: 'TModLoads Panel 仍在后台',
        content: server.isAlive() ? '服务端继续运行，朋友依然能进。' : '窗口已收进托盘。',
      });
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 端到端自检：PANEL_E2E=世界名 时走完整链路并打印结果（开发期用，正式启动不会触发）
  if (process.env.PANEL_E2E) {
    win.webContents.once('did-finish-load', () => setTimeout(() => runE2E(process.env.PANEL_E2E), 2500));
  }

  // 页面加载放到最后：先挂好监听，否则打包后加载太快会漏掉 did-finish-load
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

async function runE2E(worldName) {
  const logFile = path.join(app.getPath('userData'), 'logs', 'e2e.log');
  const tag = (m) => {
    const line = `${new Date().toISOString()} ${m}`;
    console.log(`[e2e] ${m}`);
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch {
      /* ignore */
    }
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    tag(`版本 ${app.getVersion()} 世界 ${worldName}`);
    tag(`pty 可用：${server.snapshot().consoleCapable}`);
    await js(`window.panel.saveConfig({ server: { world: ${JSON.stringify(worldName)} } })`);
    await js(`window.panel.start({ world: ${JSON.stringify(worldName)} })`);

    const t0 = Date.now();
    let snap = server.snapshot();
    while (snap.state !== 'running' && Date.now() - t0 < 90_000) {
      await sleep(1000);
      snap = server.snapshot();
      if (snap.state === 'stopped' || snap.state === 'error') break;
    }
    tag(`启动耗时 ${Math.round((Date.now() - t0) / 1000)}s state=${snap.state} port=${snap.port}`);
    if (snap.state !== 'running') {
      tag(`未进入运行态，lastError=${snap.lastError}`);
      return;
    }

    await sleep(3200); // 等命令处理器就绪
    server.say('E2E hello from panel');
    await sleep(1800);
    server.command('playing');
    await sleep(1800);
    const modLines = server.getLines(0).filter((l) => /Adding Content/i.test(l.text));
    tag(`加载内容 ${modLines.length} 条：${modLines.map((l) => l.text.replace(/.*Adding Content:\s*/, '')).join(' / ')}`);
    tag(`日志尾部：${server.getLines(6).map((l) => l.text).join(' / ')}`);

    await js(`document.querySelector('[data-route="console"]').click()`);
    await sleep(900);

    // 运行态下把几个关键页面都抓一张，用来核对真实布局
    const shotDir = path.join(app.getPath('userData'), 'logs');
    for (const view of ['overview', 'console', 'worlds', 'backups']) {
      await js(`document.querySelector('[data-route="${view}"]').click(); 1`);
      await sleep(700);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(shotDir, `e2e-${view}.png`), img.toPNG());
      tag(`已截图 e2e-${view}.png`);
    }

    const before = Date.now();
    await js('window.panel.stop()');
    let stopped = false;
    for (let i = 0; i < 40; i += 1) {
      await sleep(1000);
      if (server.snapshot().state === 'stopped') {
        stopped = true;
        break;
      }
    }
    tag(`停止 ${stopped ? '成功' : '超时'}，耗时 ${Math.round((Date.now() - before) / 1000)}s`);
    const tail = server.getLines(40).map((l) => l.text).join('\n');
    tag(`含存档落盘提示：${/Saving before exit|正在保存|退出前保存/i.test(tail)}`);
    tag('DONE');
  } catch (e) {
    tag(`失败：${e.message}`);
  }
}

/* ------------------------------------------------------------------- 托盘 */

function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  const snap = server.snapshot();
  const statusText = {
    stopped: '已停止',
    starting: '正在启动',
    running: `运行中 · ${snap.players.length} 人在线`,
    stopping: '正在停止',
    error: '出错',
  }[snap.state];
  tray.setToolTip(`TModLoads Panel — ${statusText}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `状态：${statusText}`, enabled: false },
      { type: 'separator' },
      {
        label: snap.state === 'running' ? '停止服务端' : '启动服务端',
        click: async () => {
          try {
            if (snap.state === 'running') await server.stop('tray');
            else await startServer(lastJob);
          } catch (e) {
            broadcast('server:notice', { tone: 'err', text: e.message });
          }
        },
      },
      { label: '显示面板', click: () => (win ? (win.show(), win.focus()) : createWindow()) },
      { type: 'separator' },
      {
        label: '退出',
        click: async () => {
          quitting = true;
          if (server.isAlive()) await server.stop('quit');
          app.quit();
        },
      },
    ])
  );
}

function createTray() {
  let img = nativeImage.createEmpty();
  const icoPath = path.join(__dirname, '../../build/icon.ico');
  if (fs.existsSync(icoPath)) img = nativeImage.createFromPath(icoPath);
  tray = new Tray(img);
  updateTray();
  tray.on('double-click', () => win && (win.show(), win.focus()));
}

/* -------------------------------------------------------------- 保活策略 */

function syncKeepAwake() {
  const s = config.load();
  const want = Boolean(s.behavior.keepAwake) && server.isAlive();
  if (want && !keepAwakeBlocker) {
    // 只阻止系统睡眠，不阻止屏幕关闭——用户可能还想看别的
    keepAwakeBlocker = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!want && keepAwakeBlocker) {
    if (powerSaveBlocker.isStarted(keepAwakeBlocker)) powerSaveBlocker.stop(keepAwakeBlocker);
    keepAwakeBlocker = null;
  }
}

/* ------------------------------------------------------------- 生命周期 */

app.whenReady().then(() => {
  fs.mkdirSync(path.join(app.getPath('userData'), 'logs'), { recursive: true });
  createWindow();
  startBackupScheduler();
  try {
    createTray();
  } catch {
    /* 托盘不可用不影响主功能 */
  }

  const s = config.load();
  if (s.behavior.autoStartOnLaunch && s.server.world) {
    setTimeout(() => {
      startServer(null).catch((e) => broadcast('server:notice', { tone: 'err', text: e.message }));
    }, 1200);
  }
});

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});

app.on('window-all-closed', () => {
  // 不退出：托盘常驻，服务端继续跑
});

app.on('before-quit', async () => {
  quitting = true;
});

process.on('uncaughtException', (err) => {
  // eslint-disable-next-line no-console
  console.error('[main] 未捕获异常:', err);
  try {
    fs.appendFileSync(
      path.join(app.getPath('userData'), 'logs', 'main-error.log'),
      `${nowStamp()} ${err?.stack || err}\n`
    );
  } catch {
    /* ignore */
  }
});
