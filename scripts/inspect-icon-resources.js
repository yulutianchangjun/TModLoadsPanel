'use strict';
/**
 * 解析 exe 的图标资源：GROUP_ICON 结构 + 每个 RT_ICON 的格式（DIB / PNG）。
 * 用来确认 rcedit 写入后的图标是「256px PNG + 小尺寸 DIB」的标准组合，
 * 而不是全 PNG（全 PNG 会让 Windows shell 回退成通用程序图标）。
 *
 * 用法：node scripts/inspect-icon-resources.js "dist/win-unpacked/TModLoads Panel.exe"
 */
const fs = require('fs');

const file = process.argv[2];
if (!file) {
  console.error('用法：node scripts/inspect-icon-resources.js <exe 路径>');
  process.exit(1);
}
const buf = fs.readFileSync(file);

function rvaToOff(rva) {
  const peOff = buf.readUInt32LE(0x3c);
  const numSec = buf.readUInt16LE(peOff + 6);
  const optSize = buf.readUInt16LE(peOff + 20);
  let p = peOff + 24 + optSize;
  for (let i = 0; i < numSec; i += 1) {
    const va = buf.readUInt32LE(p + 12);
    const vs = buf.readUInt32LE(p + 8);
    const raw = buf.readUInt32LE(p + 20);
    const rawsz = buf.readUInt32LE(p + 16);
    if (rva >= va && rva < va + Math.max(vs, rawsz)) return raw + (rva - va);
    p += 40;
  }
  return null;
}

function readIdEntries(off) {
  const named = buf.readUInt16LE(off + 12);
  const n = buf.readUInt16LE(off + 14);
  const out = [];
  for (let i = 0; i < named + n; i += 1) {
    const e = off + 16 + i * 8;
    const nameField = buf.readUInt32LE(e);
    const rel = buf.readUInt32LE(e + 4);
    // 关键：子节点偏移是相对资源段根目录的，不是相对当前目录
    out.push({
      name: nameField & 0x7fffffff,
      isName: (nameField >>> 31) & 1,
      isDir: (rel >>> 31) & 1,
      node: rsrcOff + (rel & 0x7fffffff),
    });
  }
  return out;
}

function leafData(node) {
  const dRva = buf.readUInt32LE(node);
  const dSize = buf.readUInt32LE(node + 4);
  const dOff = rvaToOff(dRva);
  return { dRva, dSize, dOff };
}

const peOff = buf.readUInt32LE(0x3c);
const magic = buf.readUInt16LE(peOff + 24); // 0x20b=PE32+, 0x10b=PE32
const ddBase = magic === 0x20b ? 112 : 96;  // DataDirectory 在 OptionalHeader 内的偏移
const rsrcRva = buf.readUInt32LE(peOff + 24 + ddBase + 16); // DataDirectory[2]
const rsrcOff = rvaToOff(rsrcRva);
console.log('资源目录 off=0x' + rsrcOff.toString(16));

const TYPE_NAMES = { 1: 'CURSOR', 3: 'ICON', 12: 'GROUP_CURSOR', 14: 'GROUP_ICON', 16: 'VERSION', 24: 'MANIFEST' };

for (const type of readIdEntries(rsrcOff)) {
  if (type.isName) { console.log('（跳过命名类型 @0x' + type.name.toString(16) + '）'); continue; }
  const tn = TYPE_NAMES[type.name] || ('TYPE_' + type.name);
  if (!type.isDir) { console.log(tn, '-> 直接 leaf'); continue; }
  for (const id of readIdEntries(type.node)) {
    const tag = `${tn} id=${id.isName ? '"' + id.name + '"' : id.name}`;
    if (!id.isDir) { console.log(tag, '-> 直接 leaf(异常)'); continue; }
    for (const lang of readIdEntries(id.node)) {
      const { dSize, dOff } = leafData(lang.node);
      if (tn === 'GROUP_ICON') {
        const count = buf.readUInt16LE(dOff + 4);
        const members = [];
        for (let i = 0; i < count; i += 1) {
          const m = dOff + 6 + i * 14;
          members.push({
            // RESDIR 成员的宽高各占 1 字节，0 表示 256
            w: buf.readUInt8(m) || 256,
            h: buf.readUInt8(m + 1) || 256,
            iconId: buf.readUInt16LE(m + 12),
          });
        }
        console.log(tag, `成员 ${count} 个:`, members.map(m => `${m.w}x${m.h}->icon# ${m.iconId}`).join(', '));
      } else if (tn === 'ICON') {
        const head = buf.subarray(dOff, dOff + 4);
        const isPng = head[0] === 0x89 && head[1] === 0x50;
        // DIB 条目：前 4 字节是 BITMAPINFOHEADER.biSize，宽高在 +4/+8
        const w = isPng ? '?' : buf.readInt32LE(dOff + 4);
        const h = isPng ? '?' : buf.readInt32LE(dOff + 8) / 2; // 高度含 AND mask，除以 2
        console.log(tag, `size=${dSize} 格式=${isPng ? 'PNG' : `DIB ${w}x${h}`} head=${head.toString('hex')}`);
      } else {
        console.log(tag, `size=${dSize}`);
      }
    }
  }
}
