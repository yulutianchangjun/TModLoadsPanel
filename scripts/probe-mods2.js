/**
 * 单次启动，全量输出。用来定位「服务端起不来 / mod 不加载」的真实原因。
 * 用法：node probe-mods2.js steam|nosteam
 */
const pty = require('@homebridge/node-pty-prebuilt-multiarch');
const fs = require('fs');
const path = require('path');

const TML = 'E:\\Steam\\steamapps\\common\\tModLoader';
const SAVES = 'C:\\Users\\23678\\Documents\\My Games\\Terraria\\tModLoader';
const WORLD = path.join(SAVES, 'Worlds', '改名验证图.wld');
const mode = process.argv[2] || 'steam';

const cfg = path.join('C:\\Users\\23678\\AppData\\Local\\Temp', `probe2-${mode}.txt`);
fs.writeFileSync(
  cfg,
  [
    `world=${WORLD}`,
    `worldpath=${path.join(SAVES, 'Worlds')}`,
    `port=${mode === 'steam' ? 7792 : 7791}`,
    'maxplayers=4',
    'motd=probe',
    'upnp=0',
    'language=en-US',
  ].join('\n') + '\n',
  'utf8'
);

const args = [path.join(TML, 'tModLoader.dll'), '-server', '-config', cfg, '-tmlsavedirectory', SAVES, '-noupnp'];
if (mode === 'nosteam') args.push('-nosteam');

console.log('SPAWN', args.join(' '));
const p = pty.spawn(path.join(TML, 'dotnet', 'dotnet.exe'), args, {
  cols: 200,
  rows: 60,
  cwd: TML,
  env: { ...process.env },
});

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\x1b\][^\u0007]*\u0007/g, '');
let all = '';
const t0 = Date.now();
const el = () => ((Date.now() - t0) / 1000).toFixed(1);

p.onData((d) => {
  const s = strip(d);
  all += s;
  for (const line of s.replace(/\r/g, '\n').split('\n')) {
    const t = line.trim();
    if (t && !/^\d{1,3}%$/.test(t)) console.log(`[${el()}] ${t.slice(0, 180)}`);
  }
});

setTimeout(() => {
  try { p.write('exit\r'); } catch {}
}, 45000);
setTimeout(() => {
  const clean = all.replace(/\r/g, '\n');
  console.log('\n===== 判定 =====');
  console.log('started:', /Server started/i.test(clean));
  console.log('loading 行:', (clean.match(/Loading\s+\S+/g) || []).slice(0, 15).join(' | ') || '（无）');
  console.log('mod 相关报错:', (clean.match(/.*(mod|Mod).*(error|failed|Failed|could not|Could not|missing|Missing).*/g) || []).slice(0, 6).join('\n  ') || '（无）');
  try { p.kill(); } catch {}
  setTimeout(() => process.exit(0), 600);
}, 52000);
