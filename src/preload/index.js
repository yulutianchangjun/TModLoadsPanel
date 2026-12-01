'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/** 渲染进程只能看到这些方法，拿不到 Node 和 ipcRenderer 本身 */
async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res) throw new Error('主进程没有响应');
  if (!res.ok) throw new Error(res.error || '操作失败');
  return res.data;
}

function on(channel, handler) {
  const wrapped = (_e, payload) => handler(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('panel', {
  bootstrap: () => call('app:bootstrap'),
  scan: () => call('env:scan'),
  pickInstall: () => call('env:pickInstall'),
  pickSave: () => call('env:pickSave'),
  setPath: (payload) => call('env:setPath', payload),

  worlds: () => call('data:worlds'),
  mods: () => call('data:mods'),
  backups: () => call('data:backups'),

  setModEnabled: (name, enabled) => call('mods:setEnabled', { name, enabled }),
  setAllMods: (names, enabled) => call('mods:setAll', { names, enabled }),
  pruneMods: () => call('mods:prune'),

  createWorld: (opts) => call('world:create', opts),
  renameWorld: (oldName, newName) => call('world:rename', { oldName, newName }),
  removeWorld: (name) => call('world:remove', { name }),

  saveConfig: (patch) => call('config:save', patch),

  start: (payload) => call('server:start', payload),
  stop: () => call('server:stop'),
  restart: () => call('server:restart'),
  command: (cmd) => call('server:command', cmd),
  say: (msg) => call('server:say', msg),
  kick: (p) => call('server:kick', p),
  ban: (p) => call('server:ban', p),
  saveWorld: () => call('server:save'),
  snapshot: () => call('server:snapshot'),
  lines: (n) => call('server:lines', n),

  createBackup: () => call('backup:create'),
  restoreBackup: (id) => call('backup:restore', id),
  removeBackup: (id) => call('backup:remove', id),

  netInfo: () => call('net:info'),

  writeClipboard: (t) => call('clipboard:write', t),
  openPath: (p) => call('shell:open', p),
  revealPath: (p) => call('shell:reveal', p),
  openConfigFolder: () => call('app:openConfigFolder'),
  openLogFolder: () => call('app:openLogFolder'),
  setAutoLaunch: (on) => call('app:autoLaunch', on),
  quit: () => call('app:quit'),

  onState: (h) => on('server:state', h),
  onLog: (h) => on('server:log', h),
  onPlayers: (h) => on('server:players', h),
  onProgress: (h) => on('server:progress', h),
  onBlocked: (h) => on('server:blocked', h),
  onNotice: (h) => on('server:notice', h),
  onCmd: (h) => on('server:cmd', h),

  onWorldCreateLog: (h) => on('world:create-log', h),
  onWorldCreateProgress: (h) => on('world:create-progress', h),
  onWorldCreateDone: (h) => on('world:create-done', h),
  onWorldCreateFail: (h) => on('world:create-fail', h),
});
