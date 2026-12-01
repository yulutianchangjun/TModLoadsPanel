'use strict';
/**
 * 重新生成 build/icon.ico，使用 Windows 标准格式：
 * - 256px 条目：PNG 压缩（Vista+ 官方支持）
 * - 其余尺寸：BMP/DIB（BITMAPINFOHEADER + 32bpp BGRA + AND mask）
 *
 * 为什么不能全 PNG：rcedit 会把 ico 条目原样塞进 RT_ICON，而 Windows shell
 * 对非 256px 的 PNG 条目解析不可靠，会回退到通用"程序窗口"图标
 * （electron.exe 自己也是 小尺寸 DIB + 256px PNG 的组合）。
 *
 * 用 Electron 运行：unset ELECTRON_RUN_AS_NODE && electron scripts/make-ico-dib.js
 */
const { app, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'build', 'icon-256.png');
const OUT = path.join(ROOT, 'build', 'icon.ico');
const SIZES = [256, 128, 64, 48, 32, 16];

function buildDib(img, w, h) {
  // BITMAPINFOHEADER（40 字节）
  const biHeight = h * 2; // 像素 + AND mask
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);          // biSize
  header.writeInt32LE(w, 4);            // biWidth
  header.writeInt32LE(biHeight, 8);     // biHeight
  header.writeUInt16LE(1, 12);          // biPlanes
  header.writeUInt16LE(32, 14);         // biBitCount
  header.writeUInt32LE(0, 16);          // biCompression = BI_RGB
  header.writeUInt32LE(w * h * 4, 20);  // biSizeImage（像素部分）

  // 像素：nativeImage.toBitmap() 是自顶向下 BGRA，DIB 要求自底向上
  const src = img.toBitmap();
  const stride = w * 4;
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    src.copy(px, y * stride, (h - 1 - y) * stride, (h - y) * stride);
  }

  // AND mask：每行按 32 位对齐的 1bpp，32bpp 图像全 0（不透明，alpha 由像素提供）
  const maskStride = ((w + 31) >> 5) << 2;
  const mask = Buffer.alloc(maskStride * h);

  return Buffer.concat([header, px, mask]);
}

app.whenReady().then(() => {
  const base = nativeImage.createFromPath(SRC);
  if (base.isEmpty()) {
    console.error('读取源图失败：' + SRC);
    app.exit(1);
  }

  const images = [];
  for (const s of SIZES) {
    const img = base.resize({ width: s, height: s, quality: 'best' });
    const { width, height } = img.getSize();
    if (s === 256) {
      images.push({ w: 256, h: 256, data: img.toPNG(), png: true });
    } else {
      images.push({ w: width, h: height, data: buildDib(img, width, height), png: false });
    }
  }

  // 组装 ICO
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  const dirSize = 16 * images.length;
  let offset = 6 + dirSize;
  const dirEntries = [];
  const blobs = [];
  for (const im of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(im.w >= 256 ? 0 : im.w, 0);
    e.writeUInt8(im.h >= 256 ? 0 : im.h, 1);
    e.writeUInt8(0, 2); // 调色板色数
    e.writeUInt8(0, 3); // reserved
    e.writeUInt16LE(1, 4);  // planes
    e.writeUInt16LE(32, 6); // bitcount
    e.writeUInt32LE(im.data.length, 8);
    e.writeUInt32LE(offset, 12);
    dirEntries.push(e);
    blobs.push(im.data);
    offset += im.data.length;
  }

  const ico = Buffer.concat([header, ...dirEntries, ...blobs]);
  fs.writeFileSync(OUT, ico);

  const fmt = images.map(im => `${im.w}: ${im.png ? 'PNG' : 'DIB'}(${im.data.length}B)`).join(', ');
  console.log(`已生成 ${path.relative(ROOT, OUT)}（${(ico.length / 1024).toFixed(1)} KB）：${fmt}`);
  app.exit(0);
});
