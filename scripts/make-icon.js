/**
 * 生成应用图标。纯 Node 手写 PNG + ICO 容器，不引外部依赖、不下载素材。
 * 图形与左轨的品牌标记同源：六边形 + 三条辐条，铜色描边落在暖炭底上。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'build');

const BG = [19, 17, 15, 255]; // #131110
const ACCENT = [217, 138, 74, 255]; // #D98A4A

const SS = 4; // 超采样倍数，用来磨边缘

function hexDistance(px, py, cx, cy, R) {
  // 尖顶六边形：6 个半平面求最大投影，与内切圆半径 a 比较
  const a = R * Math.cos(Math.PI / 6);
  let maxDot = -Infinity;
  for (let i = 0; i < 3; i += 1) {
    const ang = (i * 60 * Math.PI) / 180;
    const nx = Math.cos(ang);
    const ny = Math.sin(ang);
    const d = Math.abs((px - cx) * nx + (py - cy) * ny);
    if (d > maxDot) maxDot = d;
  }
  return Math.abs(maxDot - a);
}

function segDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  return Math.hypot(px - qx, py - qy);
}

function insideRoundedRect(x, y, size, radius) {
  const r = radius;
  const cx = Math.min(Math.max(x, r), size - r);
  const cy = Math.min(Math.max(y, r), size - r);
  if (x >= r && x <= size - r) return y >= 0 && y <= size;
  if (y >= r && y <= size - r) return x >= 0 && x <= size;
  return Math.hypot(x - cx, y - cy) <= r;
}

function drawIcon(size) {
  const buf = Buffer.alloc(size * size * 4, 0);
  const cx = size / 2;
  const cy = size / 2;
  const R = size * 0.335;
  const stroke = Math.max(1.4, size * 0.062);
  const corner = size * 0.22;

  // 三个辐条端点（与品牌标记一致：指向 3 个交替顶点）
  const verts = [];
  for (let i = 0; i < 6; i += 1) {
    const ang = (-90 + i * 60) * (Math.PI / 180);
    verts.push([cx + Math.cos(ang) * R, cy + Math.sin(ang) * R]);
  }

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let bgHits = 0;
      let fgHits = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          if (!insideRoundedRect(px, py, size, corner)) continue;
          bgHits += 1;
          const onHex = hexDistance(px, py, cx, cy, R) <= stroke / 2;
          let onSpoke = false;
          if (!onHex) {
            for (const vi of [0, 2, 4]) {
              const [vx, vy] = verts[vi];
              if (segDistance(px, py, cx, cy, vx, vy) <= stroke * 0.42) {
                onSpoke = true;
                break;
              }
            }
          }
          if (onHex || onSpoke) fgHits += 1;
        }
      }
      const total = SS * SS;
      const alpha = bgHits / total;
      if (alpha <= 0) continue;
      const accentMix = fgHits / Math.max(1, bgHits);
      const r = Math.round(BG[0] + (ACCENT[0] - BG[0]) * accentMix);
      const g = Math.round(BG[1] + (ACCENT[1] - BG[1]) * accentMix);
      const b = Math.round(BG[2] + (ACCENT[2] - BG[2]) * accentMix);
      const o = (y * size + x) * 4;
      buf[o] = r;
      buf[o + 1] = g;
      buf[o + 2] = b;
      buf[o + 3] = Math.round(alpha * 255);
    }
  }
  return buf;
}

function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })());
  let crc = -1;
  for (let i = 0; i < buf.length; i += 1) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** ICO 容器，内嵌 PNG（Vista 以后都支持） */
function encodeIco(images) {
  const count = images.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const entries = Buffer.alloc(16 * count);
  let offset = 6 + 16 * count;
  images.forEach(({ size, png }, i) => {
    const o = i * 16;
    entries[o] = size >= 256 ? 0 : size;
    entries[o + 1] = size >= 256 ? 0 : size;
    entries[o + 2] = 0;
    entries[o + 3] = 0;
    entries.writeUInt16LE(1, o + 4);
    entries.writeUInt16LE(32, o + 6);
    entries.writeUInt32BE(0, o + 8);
    entries.writeUInt32LE(png.length, o + 8);
    entries.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });

  return Buffer.concat([header, entries, ...images.map((i) => i.png)]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const sizes = [256, 128, 64, 48, 32, 16];
const images = sizes.map((size) => ({ size, png: encodePng(size, drawIcon(size)) }));

fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), encodeIco(images));
fs.writeFileSync(path.join(OUT_DIR, 'icon-256.png'), images[0].png);
// 托盘用 32 更清楚
fs.writeFileSync(path.join(OUT_DIR, 'tray.png'), images.find((i) => i.size === 32).png);

console.log('图标已生成：build/icon.ico, build/icon-256.png, build/tray.png');
