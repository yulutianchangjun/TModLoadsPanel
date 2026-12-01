// 验证打包产物里的原生模块二进制是否能用（ABI 是否与打包的 Electron 匹配）
const p = 'E:/OnlyMyDemo/Terraria_demo/TModLoadsPanel/dist-build3/win-unpacked/resources/app.asar.unpacked/node_modules/@homebridge/node-pty-prebuilt-multiarch';
const pty = require(p);
console.log('LOADED', typeof pty.spawn);
const term = pty.spawn('cmd.exe', ['/c', 'echo PTY_IN_PACKAGED_OK'], { cols: 80, rows: 24 });
let out = '';
term.onData((d) => (out += d));
setTimeout(() => {
  const clean = out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
  console.log('HAS_TEXT:', clean.includes('PTY_IN_PACKAGED_OK'));
  try { term.kill(); } catch {}
  process.exit(0);
}, 2500);
