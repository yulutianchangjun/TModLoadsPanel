/** 全局状态。所有视图都从这里读，写入口都集中在这里，避免各页各存一份。 */

export const state = {
  ready: false,
  config: null,
  paths: { installDir: '', saveDir: '' },
  installs: [],
  saves: [],
  server: { state: 'stopped', players: [], port: 0, world: '', uptimeMs: 0, loadPercent: null },
  worlds: [],
  selectedWorld: '',
  mods: { mods: [], enabled: [], modpacks: [] },
  backups: { snapshots: [], game: [] },
  net: { lan: [], publicIp: null, port: { free: true } },
  versions: { app: '', electron: '', node: '' },
  logLines: [],
  progress: null,
  route: 'overview',
};

const subs = new Set();

export function subscribe(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

export function emit(keys = []) {
  for (const fn of subs) fn(keys);
}

export function set(patch, keys = Object.keys(patch)) {
  Object.assign(state, patch);
  emit(keys);
}

/* --------------------------------------------------------------- 载入 */

export async function loadBootstrap() {
  const data = await window.panel.bootstrap();
  Object.assign(state, {
    ready: true,
    config: data.config,
    paths: data.paths,
    installs: data.installs,
    saves: data.saves,
    server: data.server,
    versions: data.version,
    logLines: data.log,
    selectedWorld: data.config?.server?.world || '',
    route: data.config?.ui?.lastView || 'overview',
    autoLaunch: data.autoLaunch,
    configFile: data.configFile,
    steamRoot: data.steamRoot,
  });
  emit(['boot']);
}

export async function refreshWorlds() {
  const data = await window.panel.worlds();
  set({ worlds: data.worlds, selectedWorld: data.selected || state.selectedWorld }, ['worlds']);
}

export async function refreshMods() {
  const data = await window.panel.mods();
  set({ mods: data }, ['mods']);
}

export async function refreshBackups() {
  const data = await window.panel.backups();
  set({ backups: data }, ['backups']);
}

export async function refreshNet() {
  try {
    const data = await window.panel.netInfo();
    set({ net: data }, ['net']);
  } catch {
    /* 断网时静默失败，公网地址本来就取不到 */
  }
}

export async function refreshAll() {
  await Promise.allSettled([refreshWorlds(), refreshMods(), refreshBackups()]);
}

/**
 * 选定要开的世界。
 * 必须走这里：以前各页直接改 state.selectedWorld，总览收不到通知，
 * 于是就出现"选了世界还得手动重新扫描一次总览才认"的现象。
 */
export async function selectWorld(name) {
  const next = await window.panel.saveConfig({ server: { world: name } });
  set({ config: next, selectedWorld: name }, ['selectedWorld', 'config']);
  return next;
}

/* ------------------------------------------------------------ 便捷查询 */

export function currentWorld() {
  return state.worlds.find((w) => w.name === state.selectedWorld) || null;
}

export function isRunning() {
  return state.server.state === 'running';
}

export function isBusy() {
  return state.server.state === 'starting' || state.server.state === 'stopping';
}

/** 目前探测到的服务端泰拉瑞亚版本对应能读的世界格式上限 */
export function maxWorldFormat() {
  const v = state.server?.versions?.terraria || '';
  const m = v.match(/^1\.4\.(\d+)/);
  if (!m) return null;
  const minor = Number(m[1]);
  if (minor >= 5) return 330;
  if (minor >= 4) return 279;
  if (minor === 3) return 242;
  if (minor === 2) return 230;
  if (minor === 1) return 194;
  return 186;
}

export function worldCompatible(world) {
  const max = maxWorldFormat();
  if (!max || !world?.format) return null; // 还没跑过服务端，不下判断
  return world.format <= max;
}
