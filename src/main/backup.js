'use strict';
/**
 * 世界快照。不引入压缩库——直接按目录存放，能一眼看懂、能手工还原，
 * 出问题时用户自己就能把文件拷回去。
 */
const fs = require('fs');
const path = require('path');

function pad(n) {
  return String(n).padStart(2, '0');
}

function stamp(d = new Date()) {
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

function safeName(name) {
  return String(name || 'world').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
}

class BackupManager {
  constructor(rootDir) {
    this.rootDir = rootDir; // () => 快照根目录
  }

  worldDir(worldName) {
    return path.join(this.rootDir(), safeName(worldName));
  }

  list() {
    const root = this.rootDir();
    const out = [];
    let names = [];
    try {
      names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return out;
    }
    for (const world of names) {
      const wdir = path.join(root, world);
      let snaps = [];
      try {
        snaps = fs.readdirSync(wdir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
      } catch {
        continue;
      }
      for (const snap of snaps) {
        const sdir = path.join(wdir, snap);
        let bytes = 0;
        let files = [];
        try {
          files = fs.readdirSync(sdir);
          for (const f of files) {
            try {
              bytes += fs.statSync(path.join(sdir, f)).size;
            } catch {
              /* ignore */
            }
          }
        } catch {
          continue;
        }
        let mtime = 0;
        try {
          mtime = fs.statSync(sdir).mtimeMs;
        } catch {
          /* ignore */
        }
        out.push({ world, id: snap, dir: sdir, files, bytes, mtime, hasTwld: files.some((f) => f.endsWith('.twld')) });
      }
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  /** 复制一份当前世界。返回快照信息 */
  create(worldFile, worldName, opts = {}) {
    if (!worldFile || !fs.existsSync(worldFile)) throw new Error('世界文件不存在，无法快照');
    const wdir = this.worldDir(worldName);
    fs.mkdirSync(wdir, { recursive: true });

    let id = stamp();
    let sdir = path.join(wdir, id);
    let n = 1;
    while (fs.existsSync(sdir)) {
      sdir = path.join(wdir, `${id}-${n++}`);
    }
    fs.mkdirSync(sdir, { recursive: true });

    const written = [];
    const copy = (src, destName) => {
      try {
        fs.copyFileSync(src, path.join(sdir, destName));
        written.push(destName);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    };

    copy(worldFile, path.basename(worldFile));
    copy(worldFile.replace(/\.wld$/i, '.twld'), worldFile.replace(/.*[\\/]/, '').replace(/\.wld$/i, '.twld'));
    // 保留一个说明，方便日后人工辨认
    fs.writeFileSync(
      path.join(sdir, 'snapshot.json'),
      JSON.stringify({ world: worldName, file: path.basename(worldFile), at: new Date().toISOString(), reason: opts.reason || 'manual' }, null, 2),
      'utf8'
    );

    this.prune(worldName, opts.keep);
    const st = fs.statSync(sdir);
    return { world: worldName, id: path.basename(sdir), dir: sdir, files: written, mtime: st.mtimeMs };
  }

  prune(worldName, keep) {
    const limit = Number(keep);
    if (!limit || limit <= 0) return;
    const wdir = this.worldDir(worldName);
    let snaps = [];
    try {
      snaps = fs
        .readdirSync(wdir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => ({ name: d.name, mtime: fs.statSync(path.join(wdir, d.name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
    } catch {
      return;
    }
    for (const s of snaps.slice(limit)) {
      try {
        fs.rmSync(path.join(wdir, s.name), { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  remove(snapshot) {
    try {
      fs.rmSync(snapshot.dir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 还原：先给"当前存档"再拍一张，避免还原本身变成不可逆操作。
   * 调用方必须保证服务端已停止。
   */
  restore(snapshot, worldFile) {
    const sdir = snapshot.dir;
    if (!fs.existsSync(sdir)) throw new Error('快照目录已不存在');
    const wld = fs.readdirSync(sdir).find((f) => f.toLowerCase().endsWith('.wld'));
    if (!wld) throw new Error('快照里没有 .wld 文件');
    const twld = fs.readdirSync(sdir).find((f) => f.toLowerCase().endsWith('.twld'));

    const safety = this.create(worldFile, snapshot.world, { reason: 'before-restore' });
    const targetDir = path.dirname(worldFile);
    fs.copyFileSync(path.join(sdir, wld), worldFile);
    if (twld) {
      fs.copyFileSync(path.join(sdir, twld), worldFile.replace(/\.wld$/i, '.twld'));
    }
    return { safety, restoredFrom: snapshot.id, targetDir };
  }
}

module.exports = { BackupManager, stamp };
