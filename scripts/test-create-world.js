/** 单独验证建图：不起界面，直接跑 worlds.create */
const fs = require('fs');
const worlds = require('../src/main/worlds.js');

const SAVES = 'C:\\Users\\23678\\Documents\\My Games\\Terraria\\tModLoader';
const TML = 'E:\\Steam\\steamapps\\common\\tModLoader';
const name = process.argv[2] || '面板测试图';

const bus = worlds.create({
  saveDir: SAVES,
  installDir: TML,
  runtimeDir: 'C:\\Users\\23678\\AppData\\Local\\Temp',
  name,
  size: 1,
  difficulty: 0,
  seed: '',
});

let lastPct = -1;
bus.on('progress', (p) => {
  if (p.percent !== lastPct && p.percent % 10 === 0) {
    lastPct = p.percent;
    console.log('progress', p.percent + '%', p.text.slice(0, 80));
  }
});
bus.on('log', (l) => {
  if (!/\d{1,3}%/.test(l)) console.log('  log:', l.slice(0, 120));
});
bus.on('done', (info) => {
  const st = fs.statSync(info.file);
  console.log('DONE', info.name, (st.size / 1024 / 1024).toFixed(1) + 'MB');
  process.exit(0);
});
bus.on('fail', (msg) => {
  console.log('FAIL', msg);
  process.exit(1);
});

setTimeout(() => {
  console.log('TIMEOUT');
  process.exit(2);
}, 300_000);
