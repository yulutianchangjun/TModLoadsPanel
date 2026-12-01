'use strict';
/**
 * 服务端进程管理。
 *
 * 关键点：Windows 上 tModLoader 服务端在管道 stdin 下收不到任何命令（社区已知问题），
 * 所以这里用 ConPTY 给它一个真实控制台 —— 这样 save / exit / say / kick 才真正生效，
 * 而且 exit 会走完 "Saving before exit..." 正常落盘，不是杀进程。
 */
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const os = require('os');

let pty = null;
function loadPty() {
  if (pty !== null) return pty;
  try {
    pty = require('@homebridge/node-pty-prebuilt-multiarch');
  } catch (e) {
    pty = false;
    // eslint-disable-next-line no-console
    console.error('[pty] 加载失败，控制台功能不可用:', e.message);
  }
  return pty;
}

const ANSI = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-PRZcf-nqry=><]/g;
const OSC = /\u001b\][^\u0007]*(\u0007|\u001b\\)/g;

function clean(raw) {
  return raw.replace(OSC, '').replace(ANSI, '');
}

/* 中英文都认，用户切语言不影响面板判断 */
const RE = {
  started: /(服务器已启动|Server started)/i,
  listening: /(侦听端口\s*(\d+)|Listening on port\s*(\d+))/i,
  chooseWorld: /(选择世界|Choose World)/i,
  loadFailed: /(加载失败|Load failed)/i,
  loadPercent: /(\d{1,3})\s*%/,
  saving: /(正在保存|保存世界|Backing up world file|Saving modded world data|Saving world)/i,
  saved: /(保存成功|世界已保存|World saved|Saved successfully)/i,
  join: /(已加入|has joined)/i,
  leave: /(已离开|has left)/i,
  invalidCmd: /(无效命令|Invalid command)/i,
  fatal: /(Fatal Error|Main engine crash|Unhandled exception|堆栈跟踪|stack trace)/i,
  noPlayers: /(没有玩家连接|No players connected)/i,
  playerLine: /^(.+?)\s*\((\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})\)\s*$/,
  activePlayers: /(当前玩家|Active Players)/i,
  versionBanner: /(泰拉瑞亚服务器|Terraria Server)\s*v?([\d.]+)/i,
  tmlBanner: /tModLoader\s*v?([\d.]+)/i,
};

function nowStamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

class ServerManager extends EventEmitter {
  constructor(deps) {
    super();
    this.getConfig = deps.getConfig;
    this.paths = deps.paths; // () => { installDir, saveDir }
    this.configPath = deps.configPath; // 生成 serverconfig 用的目录
    this.state = 'stopped'; // stopped | starting | running | stopping | error
    this.proc = null;
    this.startedAt = 0;
    this.pid = null;
    this.port = 0;
    this.world = '';
    this.players = [];
    this.lines = [];
    this.loadPercent = null;
    this.readyAt = 0; // 命令处理器可用的时间点
    this.commandQueue = [];
    this.pumping = false;
    this.lastError = '';
    this.restarts = 0;
    this.restartGuard = [];
    this.pollTimer = null;
    this.saveTimer = null;
    this.quietUntil = 0;
    this.capture = null;
    this._stoppingReason = '';
    this._intentionalStop = false;
    this.serverVersions = { terraria: '', tml: '' };
    this._worldRejected = false;
  }

  /* ---------------------------------------------------------------- 快照 */

  snapshot() {
    return {
      state: this.state,
      pid: this.pid,
      port: this.port,
      world: this.world,
      players: this.players,
      loadPercent: this.loadPercent,
      startedAt: this.state === 'running' ? this.startedAt : 0,
      uptimeMs: this.state === 'running' && this.startedAt ? Date.now() - this.startedAt : 0,
      restarts: this.restarts,
      lastError: this.lastError,
      versions: this.serverVersions,
      consoleCapable: Boolean(loadPty()),
    };
  }

  getLines(limit = 400) {
    return limit ? this.lines.slice(-limit) : this.lines;
  }

  /* ------------------------------------------------------------ 构建配置 */

  /** 生成服务端配置文件。所有路径来自用户选择，不含任何写死值。 */
  writeServerConfig(job) {
    const dir = this.configPath();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'serverconfig.txt');
    const s = this.getConfig();
    const lines = [
      `world=${job.worldFile}`,
      `worldpath=${path.dirname(job.worldFile)}`,
      `port=${job.port}`,
      `maxplayers=${job.maxPlayers}`,
      `password=${job.password}`,
      `motd=${job.motd}`,
      `secure=${job.secure ? 1 : 0}`,
      `upnp=${job.upnp ? 1 : 0}`,
      // 固定英文：tModLoader 会把控制台命令名一起本地化，中文下 playing 变成「游戏中」，
      // 命令表就不稳定了。面板要能可靠地 save / exit / say / kick，只能用英文命令。
      'language=en-US',
      `priority=2`,
      `worldrollbackstokeep=${s.behavior?.worldRollbacks || 5}`,
      'npcstream=60',
      'disableannouncementbox=1',
    ];
    fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
    return file;
  }

  /* ---------------------------------------------------------------- 启动 */

  async start(job, opts = {}) {
    if (this.state === 'running' || this.state === 'starting') {
      throw new Error('服务端已在运行');
    }
    const install = this.paths().installDir;
    const save = this.paths().saveDir;
    if (!install) throw new Error('还没有指定 tModLoader 安装目录');
    if (!job.worldFile || !fs.existsSync(job.worldFile)) throw new Error('世界文件不存在，请重新选择');

    const api = loadPty();
    if (!api) throw new Error('控制台组件不可用，无法启动（缺少 ConPTY 模块）');

    const cfgFile = this.writeServerConfig(job);
    const dll = path.join(install, 'tModLoader.dll');
    if (!fs.existsSync(dll)) throw new Error(`安装目录里找不到 tModLoader.dll：${install}`);

    const runtime = fs.existsSync(path.join(install, 'dotnet', 'dotnet.exe'))
      ? path.join(install, 'dotnet', 'dotnet.exe')
      : 'dotnet';

    const args = [
      dll,
      '-server',
      '-config',
      cfgFile,
      '-tmlsavedirectory',
      save,
      job.steam ? '-steam' : '-nosteam',
      job.upnp ? '' : '-noupnp',
    ].filter(Boolean);

    this.world = job.worldName || path.basename(job.worldFile, '.wld');
    this.port = job.port;
    this.loadPercent = 0;
    this.lastError = '';
    this._intentionalStop = false;
    this.state = 'starting';
    this.emit('state', this.snapshot());
    this.log('sys', `启动 ${this.world} · 端口 ${this.port}`);

    let child;
    try {
      child = api.spawn(runtime, args, {
        name: 'xterm-256color',
        cols: 200,
        rows: 50,
        cwd: install,
        env: { ...process.env, TERM: 'xterm-256color' },
      });
    } catch (e) {
      this.state = 'error';
      this.lastError = e.message;
      this.emit('state', this.snapshot());
      throw e;
    }

    this.proc = child;
    this.pid = child.pid;
    let carry = '';

    child.onData((chunk) => {
      const text = clean(chunk).replace(/\r\n/g, '\n');
      carry += text;
      const parts = carry.split('\n');
      carry = parts.pop();
      for (const p of parts) this._handleLine(p.replace(/\r/g, '').trimEnd());
      // 进度条用 \r 原地刷新，单独处理残留
      if (carry.length > 4000) carry = carry.slice(-2000);
    });

    child.onExit(({ exitCode }) => this._handleExit(exitCode));

    return true;
  }

  /* ------------------------------------------------------------ 行处理 */

  _handleLine(raw) {
    const line = raw.replace(/^\s+/, '');
    if (!line) return;

    // 进度百分比（世界加载/安置液体）
    const pct = line.match(RE.loadPercent);
    if (pct && /安置|Loading|Settling|液体|世界|World/i.test(line)) {
      const v = Math.min(100, parseInt(pct[1], 10));
      if (this.loadPercent === null || v >= this.loadPercent) {
        this.loadPercent = v;
        this.emit('progress', { percent: v, label: line.replace(/\s*\d{1,3}\s*%/, '').trim() });
      }
      return;
    }

    const vT = line.match(RE.versionBanner);
    if (vT) this.serverVersions.terraria = vT[2];
    const vM = line.match(RE.tmlBanner);
    if (vM) this.serverVersions.tml = vM[1];

    // 世界选择菜单 = 世界没被接受，这不是正常路径，要把原因说出来
    if (RE.chooseWorld.test(line) && this.state === 'starting') {
      this._worldRejected = true;
      this.lastError = '服务端没能加载指定的世界，退回到了世界选择菜单。多半是这个世界的格式高于服务端内置的泰拉瑞亚版本。';
      this.emit('blocked', { reason: 'world-rejected' });
      // 停在菜单上没人能操作，自己收场，别留一个僵着的进程
      setTimeout(() => {
        if (this.proc) {
          this._intentionalStop = true;
          try {
            this.proc.kill();
          } catch {
            /* ignore */
          }
        }
      }, 800);
    }
    if (RE.loadFailed.test(line)) {
      this.lastError = '世界加载失败：文件可能来自更高版本的泰拉瑞亚';
    }

    if (RE.listening.test(line)) {
      const m = line.match(RE.listening);
      const p = m[2] || m[3];
      if (p) this.port = parseInt(p, 10);
    }

    if (RE.started.test(line)) {
      this.state = 'running';
      this.startedAt = Date.now();
      this.loadPercent = 100;
      // 命令处理器要等一会儿才真正就绪，太早发命令只会得到「无效命令」
      this.readyAt = Date.now() + 2600;
      this.emit('state', this.snapshot());
      this._startPolling();
      this._startAutoSave();
    }

    // 玩家进出
    if (RE.join.test(line)) {
      const m = line.match(/^(.+?)\s*(?:已加入|has joined)/i);
      if (m) this._addPlayer(m[1].trim());
    }
    if (RE.leave.test(line)) {
      const m = line.match(/^(.+?)\s*(?:已离开|has left)/i);
      if (m) this._removePlayer(m[1].trim());
    }

    // 轮询 playing 的回包，先收进捕获区，不污染用户看的日志
    if (this.capture) {
      this.capture.push(line);
      const pl = line.match(RE.playerLine);
      if (pl) this.capture.players.push({ name: pl[1].trim(), address: `${pl[2]}:${pl[3]}` });
    }

    if (RE.fatal.test(line)) {
      this.lastError = line.slice(0, 300);
    }

    let level = 'info';
    if (RE.fatal.test(line)) level = 'err';
    else if (RE.join.test(line)) level = 'join';
    else if (RE.saved.test(line) || RE.saving.test(line)) level = 'sys';
    else if (/warn|警告/i.test(line)) level = 'warn';
    // tML 每次启动都会报几行无害的访问拒绝（写快捷方式失败之类），别让它抢视线
    else if (/\(0x[0-9A-Fa-f]+\)|see server\.log|Silently Caught Exception/i.test(line)) level = 'dim';

    this.log(level, line, { quiet: Date.now() < this.quietUntil });
  }

  log(level, text, opts = {}) {
    const line = { t: Date.now(), level, text };
    this.lines.push(line);
    if (this.lines.length > 3000) this.lines.splice(0, this.lines.length - 3000);
    if (!opts.quiet) this.emit('log', line);
  }

  /* -------------------------------------------------------------- 玩家 */

  _addPlayer(name) {
    if (!name) return;
    if (this.players.some((p) => p.name === name)) return;
    this.players.push({ name, address: '' });
    this.emit('players', this.players);
  }

  _removePlayer(name) {
    const before = this.players.length;
    this.players = this.players.filter((p) => p.name !== name);
    if (this.players.length !== before) this.emit('players', this.players);
  }

  _replacePlayers(list) {
    const sig = (arr) => arr.map((p) => p.name).sort().join('|');
    if (sig(list) === sig(this.players)) {
      this.players = list;
      return;
    }
    this.players = list;
    this.emit('players', this.players);
  }

  _startPolling() {
    this._stopPolling();
    // 定期问一次在线名单，纠偏"漏掉加入/离开日志"的情况
    this.pollTimer = setInterval(() => this.syncPlayers(), 12000);
  }

  _stopPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  syncPlayers() {
    if (this.state !== 'running') return;
    this.capture = { players: [], lines: [] };
    this.quietUntil = Date.now() + 2200;
    this.command('playing', { silent: true });
    setTimeout(() => {
      if (!this.capture) return;
      this._replacePlayers(this.capture.players);
      this.capture = null;
    }, 1600);
  }

  /* -------------------------------------------------------------- 命令 */

  /** 命令排队发送，保证顺序、间隔，并在命令表未就绪时补发一次 */
  command(cmd, opts = {}) {
    if (!this.proc || this.state === 'stopped') return false;
    this.commandQueue.push({ cmd, retry: 1, silent: Boolean(opts.silent) });
    this._pump();
    return true;
  }

  async _pump() {
    if (this.pumping) return;
    this.pumping = true;
    while (this.commandQueue.length) {
      const job = this.commandQueue.shift();
      const wait = Math.max(0, this.readyAt - Date.now());
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (!this.proc) break;
      try {
        this.proc.write(job.cmd + '\r');
      } catch {
        break;
      }
      if (!job.silent) this.emit('cmd', job.cmd);
      await new Promise((r) => setTimeout(r, 320));
    }
    this.pumping = false;
  }

  say(message) {
    if (!message) return false;
    return this.command(`say ${message}`);
  }

  kick(player) {
    return player ? this.command(`kick ${player}`) : false;
  }

  ban(player) {
    return player ? this.command(`ban ${player}`) : false;
  }

  save() {
    return this.command('save');
  }

  /* ---------------------------------------------------------- 定时存档 */

  _startAutoSave() {
    this._stopAutoSave();
    const s = this.getConfig();
    const min = Number(s.behavior?.autoSaveMin) || 0;
    if (min <= 0) return;
    this.saveTimer = setInterval(() => {
      if (this.state === 'running') this.save();
    }, min * 60 * 1000);
  }

  _stopAutoSave() {
    if (this.saveTimer) clearInterval(this.saveTimer);
    this.saveTimer = null;
  }

  /* ---------------------------------------------------------------- 停止 */

  async stop(reason = 'manual') {
    if (!this.proc || this.state === 'stopped') return;
    if (this.state === 'stopping') return;
    this._intentionalStop = true;
    this._stoppingReason = reason;
    this.state = 'stopping';
    this.emit('state', this.snapshot());
    this.log('sys', '正在停止服务端，等待世界落盘');

    const proc = this.proc;
    const exited = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 26000);
      proc.onExit(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });

    // 先明确存档，再 exit；exit 自身也会存一次，双保险
    try {
      proc.write('save\r');
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 1400));
    try {
      proc.write('exit\r');
    } catch {
      /* ignore */
    }

    let ok = await exited;
    if (!ok) {
      this.log('warn', '服务端未在 26 秒内退出，强制结束进程');
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
      await new Promise((r) => setTimeout(r, 1200));
      ok = await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), 2000))]);
    }
    // onExit 里会做收尾
    return ok;
  }

  _handleExit(code) {
    this._stopPolling();
    this._stopAutoSave();
    const wasIntentional = this._intentionalStop;
    const uptime = this.startedAt ? Date.now() - this.startedAt : 0;
    this.proc = null;
    this.pid = null;
    this.players = [];
    this.startedAt = 0;
    // 世界被拒收导致的退出要显示成"出错"，不能伪装成正常停止
    this.state = this._worldRejected ? 'error' : 'stopped';
    this.emit('players', []);
    this.emit('state', this.snapshot());
    this.log(
      'sys',
      this._worldRejected
        ? '服务端已退出（世界未被接受）'
        : wasIntentional
          ? `服务端已停止（退出码 ${code}）`
          : `服务端意外退出（退出码 ${code}）`
    );
    this._worldRejected = false;

    if (!wasIntentional && uptime > 0) {
      this.emit('crashed', { code, uptime, error: this.lastError });
    }
    this._intentionalStop = false;
    this.emit('exited', { code, intentional: wasIntentional });
  }

  /** 崩溃后是否该自动拉起 —— 由外部决定，这里只提供判断依据 */
  shouldRestartAfterCrash() {
    const s = this.getConfig();
    if (!s.behavior?.autoRestart) return false;
    const windowMs = (Number(s.behavior?.restartWindowMin) || 15) * 60 * 1000;
    const now = Date.now();
    this.restartGuard = this.restartGuard.filter((t) => now - t < windowMs);
    if (this.restartGuard.length >= (Number(s.behavior?.maxRestarts) || 6)) return false;
    this.restartGuard.push(now);
    this.restarts += 1;
    return true;
  }

  isAlive() {
    return Boolean(this.proc) && this.state !== 'stopped';
  }
}

module.exports = { ServerManager, nowStamp, clean };
