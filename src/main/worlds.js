'use strict';
/**
 * 世界管理：新建、改名、删除。
 *
 * 两条必须守住的规则：
 * 1. 世界名存在 .wld 文件头里（7 位长度前缀 + UTF-8），只改文件名是假改名——
 *    服务端日志里读出来的仍然是旧名。所以改名要就地改字节，且新名必须与旧名
 *    字节数完全相同，否则后续字段全部错位，存档直接损坏。
 * 2. 删除不做真删，移到 Worlds/.trash/ 下，随时能捡回来。
 */
const fs = require('fs');
const path = require('path');
const net = require('net');

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

const COMPANION_EXT = ['.wld', '.twld', '.wld.bak', '.wld.bak2', '.wld.bak3', '.wld.bak4', '.twld.bak'];

function worldFiles(saveDir, name) {
  const dir = path.join(saveDir, 'Worlds');
  return COMPANION_EXT.map((ext) => path.join(dir, `${name}${ext}`)).filter(isFile);
}

/** 名字是否已被占用（任一附属文件存在就算占用） */
function nameTaken(saveDir, name) {
  return worldFiles(saveDir, name).length > 0;
}

function freePort(start = 7801, end = 7899) {
  const tryOne = (port) =>
    new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(port, '0.0.0.0');
    });
  return (async () => {
    for (let p = start; p <= end; p += 1) {
      // eslint-disable-next-line no-await-in-loop
      if (await tryOne(p)) return p;
    }
    throw new Error('找不到空闲端口用于建图');
  })();
}

/* --------------------------------------------------------------- 改名 */

/**
 * 就地改写存档里的世界名。
 * 返回 { patched: 命中处数, bytes: 名字字节数 }
 */
function patchWorldNameFile(file, oldName, newName) {
  const buf = fs.readFileSync(file);
  const oldBuf = Buffer.from(oldName, 'utf8');
  const newBuf = Buffer.from(newName, 'utf8');
  if (oldBuf.length !== newBuf.length) {
    throw new Error(
      `泰拉瑞亚把世界名写在存档内部，新旧名字的字节数必须一致才能安全改写。` +
        `「${oldName}」是 ${oldBuf.length} 字节，「${newName}」是 ${newBuf.length} 字节。` +
        `四个汉字（12 字节）换四个汉字是安全的；长度不同请用「复制世界」另开一个。`
    );
  }

  let patched = 0;
  let from = 0;
  for (;;) {
    const at = buf.indexOf(oldBuf, from);
    if (at === -1) break;
    // 前面一个字节必须是长度前缀，否则可能误伤数据区里的同名文本
    if (buf[at - 1] === oldBuf.length) {
      newBuf.copy(buf, at);
      patched += 1;
    }
    from = at + oldBuf.length;
  }
  if (!patched) throw new Error('这个世界的文件里找不到可改写的名字段，已放弃修改');

  const tmp = `${file}.renaming`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
  return { patched, bytes: oldBuf.length };
}

function rename(saveDir, oldName, newName) {
  const clean = String(newName || '').trim();
  if (!clean) throw new Error('新名字不能为空');
  if (clean === oldName) throw new Error('新旧名字一样');
  if (/[\\/:*?"<>|]/.test(clean)) throw new Error('名字里不能有 \\ / : * ? " < > |');
  if (nameTaken(saveDir, clean)) throw new Error(`已经有一个叫「${clean}」的世界了`);

  const dir = path.join(saveDir, 'Worlds');
  const wld = path.join(dir, `${oldName}.wld`);
  if (!isFile(wld)) throw new Error(`找不到世界文件：${oldName}.wld`);

  // 先备份，改字节这种事必须有退路
  const safety = path.join(dir, `${oldName}.wld.prerename`);
  fs.copyFileSync(wld, safety);

  let info;
  try {
    info = patchWorldNameFile(wld, oldName, clean);
  } catch (e) {
    try {
      fs.unlinkSync(safety);
    } catch {
      /* ignore */
    }
    throw e;
  }

  // 名字改完再连附属文件一起改名
  const moved = [];
  for (const ext of COMPANION_EXT) {
    const from = path.join(dir, `${oldName}${ext}`);
    if (!isFile(from)) continue;
    const to = path.join(dir, `${clean}${ext}`);
    fs.renameSync(from, to);
    moved.push(path.basename(to));
  }

  try {
    fs.unlinkSync(safety);
  } catch {
    /* ignore */
  }
  return { name: clean, renamed: moved, patched: info.patched };
}

/* --------------------------------------------------------------- 删除 */

/** 软删除：挪进 Worlds/.trash/<时间戳>-<名字>/，不做不可逆操作 */
function remove(saveDir, name) {
  const dir = path.join(saveDir, 'Worlds');
  const files = worldFiles(saveDir, name);
  if (!files.length) throw new Error(`没有找到叫「${name}」的世界文件`);

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const trash = path.join(dir, '.trash', `${stamp}-${name}`);
  fs.mkdirSync(trash, { recursive: true });
  const moved = [];
  for (const f of files) {
    const to = path.join(trash, path.basename(f));
    fs.renameSync(f, to);
    moved.push(path.basename(f));
  }
  return { trash, moved };
}

/* --------------------------------------------------------------- 新建 */

/**
 * 建图。走 tModLoader 自己的 -autocreate 流程：
 * 配置里写 world=<尚不存在的路径> + autocreate=尺寸，服务端发现没有世界就会现场生成，
 * 生成完直接开始托管，我们再让它 exit 落盘。
 */
function create({ saveDir, installDir, runtimeDir, name, size, difficulty, seed, extraArgs = [] }) {
  const EventEmitter = require('events');
  const bus = new EventEmitter();
  const clean = String(name || '').trim();
  if (!clean) throw new Error('世界名不能为空');
  if (/[\\/:*?"<>|]/.test(clean)) throw new Error('名字里不能有 \\ / : * ? " < > |');
  if (nameTaken(saveDir, clean)) throw new Error(`已经有一个叫「${clean}」的世界了`);

  const sizeNum = [1, 2, 3].includes(Number(size)) ? Number(size) : 1;
  const diffNum = [0, 1, 2].includes(Number(difficulty)) ? Number(difficulty) : 0;
  const worldPath = path.join(saveDir, 'Worlds', `${clean}.wld`);

  (async () => {
    let pty;
    try {
      pty = require('@homebridge/node-pty-prebuilt-multiarch');
    } catch {
      bus.emit('fail', '控制台组件不可用，无法建图');
      return;
    }

    const port = await freePort();
    const cfgDir = path.join(runtimeDir || require('os').tmpdir(), 'runtime');
    fs.mkdirSync(cfgDir, { recursive: true });
    const cfgFile = path.join(cfgDir, `autocreate-${Date.now()}.txt`);
    const lines = [
      `world=${worldPath}`,
      `worldpath=${path.join(saveDir, 'Worlds')}`,
      `autocreate=${sizeNum}`,
      `worldname=${clean}`,
      `difficulty=${diffNum}`,
      `port=${port}`,
      'maxplayers=2',
      'upnp=0',
      'language=en-US',
      'priority=2',
    ];
    if (seed) lines.push(`seed=${seed}`);
    fs.writeFileSync(cfgFile, lines.join('\n') + '\n', 'utf8');

    const dll = path.join(installDir, 'tModLoader.dll');
    const runtime = fs.existsSync(path.join(installDir, 'dotnet', 'dotnet.exe'))
      ? path.join(installDir, 'dotnet', 'dotnet.exe')
      : 'dotnet';
    const args = [dll, '-server', '-config', cfgFile, '-tmlsavedirectory', saveDir, '-noupnp', ...extraArgs];
    // 同启动逻辑：Steam 库里的安装不要传任何 Steam 相关 flag，交给它自动识别
    if (!/[\\/]steamapps[\\/]/i.test(installDir)) args.push('-nosteam');

    const proc = pty.spawn(runtime, args, {
      cols: 200,
      rows: 50,
      cwd: installDir,
      env: { ...process.env, TERM: 'xterm-256color' },
    });

    const strip = (s) => s.replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '').replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-PRZcf-nqry=><]/g, '');
    let done = false;
    let buf = '';

    proc.onData((d) => {
      const text = strip(d).replace(/\r/g, '\n');
      buf += text;
      const pct = text.match(/(\d{1,3})\s*%/);
      if (pct) bus.emit('progress', { percent: Math.min(100, Number(pct[1])), text: text.trim().slice(0, 120) });
      const line = text.trim();
      if (line) bus.emit('log', line.slice(0, 200));

      if (!done && /Server started/i.test(text)) {
        done = true;
        setTimeout(() => {
          try {
            proc.write('exit\r');
          } catch {
            /* ignore */
          }
        }, 2000);
      }
    });

    proc.onExit(() => {
      try {
        fs.unlinkSync(cfgFile);
      } catch {
        /* ignore */
      }
      if (isFile(worldPath)) bus.emit('done', { name: clean, file: worldPath });
      else bus.emit('fail', '世界没有生成成功，看看下面的输出');
    });

    // 兜底：大世界最慢三分钟左右，超过就放弃
    setTimeout(() => {
      if (done) return;
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
      bus.emit('fail', '建图超时（5 分钟），已中止');
    }, 300_000);
  })().catch((e) => bus.emit('fail', e.message));

  return bus;
}

module.exports = { create, rename, remove, worldFiles, nameTaken, COMPANION_EXT };
