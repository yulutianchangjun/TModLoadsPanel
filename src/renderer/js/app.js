import { h, icon, toast, dialog, clear, STATE_TEXT } from './ui.js';
import {
  state,
  loadBootstrap,
  refreshAll,
  refreshWorlds,
  refreshMods,
  refreshBackups,
  refreshNet,
  subscribe,
  emit,
  isRunning,
} from './store.js';
import * as overview from './views/overview.js';
import * as worlds from './views/worlds.js';
import * as mods from './views/mods.js';
import * as consoleView from './views/console.js';
import * as backups from './views/backups.js';
import * as settings from './views/settings.js';

const VIEWS = {
  overview,
  worlds,
  mods,
  console: consoleView,
  backups,
  settings,
};

const mounted = new Set();

/** 每个视图挂载到哪儿，各自打交道的容器不一样 */
const MOUNT_TARGET = {
  overview: null, // 整个 section，内部自己找 [data-stage]
  worlds: '[data-worlds-list]',
  mods: '[data-mods-list]',
  console: null, // 整个 section，需要表单和日志两处
  backups: '[data-backups-list]',
  settings: '[data-settings]',
};

function mountView(name) {
  if (mounted.has(name)) return;
  const section = document.querySelector(`[data-view="${name}"]`);
  if (!section) return;
  const target = MOUNT_TARGET[name] ? section.querySelector(MOUNT_TARGET[name]) : section;
  try {
    VIEWS[name].mount(target || section);
    mounted.add(name);
  } catch (e) {
    console.error(`挂载 ${name} 失败`, e);
  }
}

/* ---------------------------------------------------------------- 路由 */

function routeTo(name, { persist = true } = {}) {
  if (!VIEWS[name]) name = 'overview';
  state.route = name;
  for (const el of document.querySelectorAll('.nav-item')) {
    const on = el.dataset.route === name;
    if (on) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  for (const el of document.querySelectorAll('[data-view]')) {
    const on = el.dataset.view === name;
    if (on) el.setAttribute('data-active', '');
    else el.removeAttribute('data-active');
  }
  mountView(name);
  if (persist) window.panel.saveConfig({ ui: { lastView: name } }).catch(() => {});
}

/* ------------------------------------------------------------ 左轨状态 */

function paintRail() {
  const dot = document.querySelector('[data-rail-dot]');
  const text = document.querySelector('[data-rail-state]');
  const meta = document.querySelector('[data-rail-meta]');
  const st = state.server.state;

  dot.dataset.state = st;
  if (st === 'running' && state.server.world) {
    text.textContent = `${state.server.world}`;
    meta.textContent = `${state.server.players.length} 人在线 · :${state.server.port}`;
  } else if (st === 'stopped' && state.server.world) {
    text.textContent = '已停止';
    meta.textContent = state.server.world;
  } else {
    text.textContent = STATE_TEXT[st] || st;
    meta.textContent = st === 'stopped' ? '未开服' : '';
  }
}

function paintCounts() {
  const set = (name, v) => {
    const el = document.querySelector(`[data-count="${name}"]`);
    if (el) el.textContent = v ? String(v) : '';
  };
  set('worlds', state.worlds.length);
  set('mods', (state.mods?.mods || []).length);
  set('backups', (state.backups?.snapshots || []).length);
}

/* -------------------------------------------------------------- 事件接线 */

function wireEvents() {
  window.panel.onState((snap) => {
    const prev = state.server.state;
    state.server = { ...state.server, ...snap };
    if (snap.state === 'starting') state.progress = null;
    if (snap.state !== 'starting') state.progress = null;
    state.server.uptimeMs = snap.uptimeMs || 0;
    // 进入运行态那一下，状态点扩散一次（整页唯一编排动效）
    if (snap.state === 'running' && prev !== 'running') {
      const dot = document.querySelector('[data-stage-dot]');
      if (dot) {
        dot.dataset.pulse = '1';
        setTimeout(() => delete dot.dataset.pulse, 600);
      }
      toast('服务端已启动，朋友现在可以进了', 'ok');
      refreshNet();
    }
    paintRail();
    emit(['server']);
  });

  window.panel.onLog((line) => {
    state.logLines.push(line);
    if (state.logLines.length > 3000) state.logLines.splice(0, state.logLines.length - 3000);
    emit(['log']);
  });

  window.panel.onPlayers((list) => {
    state.server.players = list;
    paintRail();
    emit(['server', 'players']);
  });

  window.panel.onProgress((p) => {
    state.progress = p;
    state.server.loadPercent = p.percent;
    emit(['progress']);
  });

  window.panel.onBlocked(({ reason }) => {
    if (reason === 'world-rejected') {
      toast('服务端没能加载这个世界，已在控制台里给出原因', 'err');
      routeTo('console');
    }
  });

  window.panel.onNotice(({ tone, text }) => toast(text, tone));
}

/* ------------------------------------------------------------------ 启动 */

async function boot() {
  try {
    await loadBootstrap();
  } catch (e) {
    document.body.append(
      h('div', { class: 'dialog-backdrop' }, h('div', { class: 'dialog' }, h('h2', { class: 'dialog-title' }, '启动失败'), h('p', { class: 'dialog-body' }, e.message)))
    );
    return;
  }

  for (const el of document.querySelectorAll('.nav-item')) {
    el.addEventListener('click', () => routeTo(el.dataset.route));
  }

  wireEvents();
  paintRail();
  paintCounts();

  subscribe((keys) => {
    if (keys.some((k) => ['worlds', 'mods', 'backups'].includes(k))) paintCounts();
    if (keys.includes('server')) paintRail();
  });

  routeTo(state.route || 'overview', { persist: false });
  await refreshAll();
  refreshNet();

  const firstRun = !state.paths.installDir || !state.paths.saveDir;
  if (firstRun) {
    routeTo('settings');
    if (!state.paths.installDir) {
      toast('没有自动找到 tModLoader 安装目录，请在设置里选一下', 'err');
    }
  }
}

/* ------------------------------------------------------ 视图里的按钮动作 */

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  try {
    if (act === 'world-create') worlds.openCreateDialog();
    if (act === 'reload-worlds') {
      await refreshWorlds();
      toast('已重新扫描世界', 'ok');
    }
    if (act === 'open-worlds-dir') window.panel.openPath(`${state.paths.saveDir}\\Worlds`);
    if (act === 'reload-mods') {
      await refreshMods();
      toast('已重新扫描模组', 'ok');
    }
    if (act === 'open-mods-dir') window.panel.openPath(`${state.paths.saveDir}\\Mods`);
    if (act === 'console-clear') consoleView.clearScreen();
    if (act === 'console-save') {
      await window.panel.saveWorld();
      toast('已发送存档指令', 'ok');
    }
    if (act === 'backup-create') {
      if (!state.selectedWorld) {
        toast('先选一个世界', 'err');
        return;
      }
      await window.panel.createBackup();
      await refreshBackups();
      toast('快照已创建', 'ok');
    }
  } catch (err) {
    toast(err.message, 'err');
  }
});

/* 快捷键：Ctrl+1..6 切页，Ctrl+R 重启服务端 */
document.addEventListener('keydown', (e) => {
  if (!e.ctrlKey || e.altKey) return;
  const order = ['overview', 'worlds', 'mods', 'console', 'backups', 'settings'];
  const n = Number(e.key);
  if (n >= 1 && n <= order.length) {
    e.preventDefault();
    routeTo(order[n - 1]);
  }
  if (e.key.toLowerCase() === 'r' && isRunning()) {
    e.preventDefault();
    dialog({
      title: '重启服务端？',
      body: '会先让服务端存档再退出，然后重新加载世界。在线的人会掉线，需要重连。',
      confirmText: '重启',
      onConfirm: async () => {
        try {
          await window.panel.restart();
        } catch (err) {
          toast(err.message, 'err');
        }
      },
    });
  }
});

// store 的 emit 需要在非模块内部也能调用到
boot();
