/** 用 Electron 的文件图标接口把 exe 实际生效的图标导出来，肉眼核对 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = 'E:\\OnlyMyDemo\\Terraria_demo\\TModLoadsPanel';
const OUT = path.join(ROOT, 'shots', 'icons');

const targets = {
  'app.png': path.join(ROOT, 'shots', 'icons', 'iconed-app.exe'),
  'setup.png': path.join(ROOT, 'dist-pkg2', 'TModLoads Panel Setup 1.0.0.exe'),
  'before.png': path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
};

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, file] of Object.entries(targets)) {
    if (!fs.existsSync(file)) {
      console.log('MISSING', name, file);
      continue;
    }
    const img = await app.getFileIcon(file, { size: 'large' });
    const png = img.toPNG();
    fs.writeFileSync(path.join(OUT, name), png);
    console.log('OK', name, `${img.getSize().width}x${img.getSize().height}`, `${(png.length / 1024).toFixed(1)}KB`);
  }
  app.exit(0);
});
