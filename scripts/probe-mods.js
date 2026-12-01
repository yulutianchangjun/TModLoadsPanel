/**
 * 探针对比：服务端在 -steam / -nosteam 两种模式下，创意工坊 mod 是否被加载。
 * 结论会决定面板的启动参数与 mod 同步策略。
 */
const pty = require('@homebridge/node-pty-prebuilt-multiarch');
const fs = require('fs');
const path = require('path');

const TML = 'E:\\Steam\\steamapps\\common\\tModLoader';
const SAVES = 'C:\\Users\\23678\\Documents\\My Games\\Terraria\\tModLoader';
const WORLD = path.join(SAVES, 'Worlds', '诧异袜子.wld');

const enabled = JSON.parse(fs.readFileSync(path.join(SAVES, 'Mods', 'enabled.json'), 'utf8'));
console.log('enabled.json =', enabled.join(', '));

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\x1b\][^\u0007]*\u0007/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(mode, port) {
  const cfg = path.join('C:\\Users\\23678\\AppData\\Local\\Temp', `probe-${mode}.txt`);
  fs.writeFileSync(
    cfg,
    [
      `world=${WORLD}`,
      `worldpath=${path.join(SAVES, 'Worlds')}`,
      `port=${port}`,
      'maxplayers=4',
      'password=',
      'motd=probe',
      'upnp=0',
      'language=en-US',
    ].join('\n') + '\n',
    'utf8'
  );

  const args = [path.join(TML, 'tModLoader.dll'), '-server', '-config', cfg, '-tmlsavedirectory', SAVES];
  if (mode === 'nosteam') args.push('-nosteam');
  args.push('-noupnp');

  const p = pty.spawn(path.join(TML, 'dotnet', 'dotnet.exe'), args, {
    cols: 160,
    rows: 50,
    cwd: TML,
    env: { ...process.env },
  });

  let all = '';
  let started = false;
  p.onData((d) => {
    const s = strip(d);
    all += s;
    if (!started && /Server started/i.test(s)) {
      started = true;
      setTimeout(() => { try { p.write('exit\r'); } catch {} }, 2500);
    }
  });

  const t0 = Date.now();
  while (Date.now() - t0 < 75_000) {
    await sleep(500);
    if (/Saving before exit|Server stopped/i.test(all) || started === false && Date.now() - t0 > 70_000) break;
    if (started && /Saving before exit/i.test(all)) break;
  }
  await sleep(2500);
  try { p.kill(); } catch {}

  const clean = all.replace(/\r/g, '\n');
  const loaded = enabled.filter((name) => new RegExp(`Loading\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(clean));
  const anyLoading = (clean.match(/Loading\s+\S+\s+v?[\d.]+/g) || []).slice(0, 12);
  console.log(`\n===== ${mode} =====`);
  console.log('started:', started);
  console.log('命中已启用 mod 数:', loaded.length, '/', enabled.length, loaded.length ? '→ ' + loaded.join(', ') : '');
  console.log('所有 Loading 行:', anyLoading.length ? anyLoading.join(' | ') : '（无）');
  const modLine = clean.match(/Mod Load Completed[^\n]*/i);
  console.log('Mod Load 行:', modLine ? modLine[0] : '（无）');
}

(async () => {
  await run('steam', 7794);
  await run('nosteam', 7793);
  process.exit(0);
})();
