'use strict';
/**
 * 读 PE 的资源目录，确认 exe 里到底有哪些资源类型。
 * RT_ICON = 3，RT_GROUP_ICON = 14。顺带看 ELECTRONASAR（asar 完整性校验用的）还在不在。
 */
const fs = require('fs');

const TYPE_NAMES = {
  1: 'CURSOR',
  2: 'BITMAP',
  3: 'ICON',
  4: 'MENU',
  5: 'DIALOG',
  6: 'STRING',
  9: 'ACCELERATOR',
  10: 'RCDATA',
  12: 'GROUP_CURSOR',
  14: 'GROUP_ICON',
  16: 'VERSION',
  24: 'MANIFEST',
};

function readResources(file) {
  const b = fs.readFileSync(file);
  const peOff = b.readUInt32LE(0x3c);
  if (b.readUInt32LE(peOff) !== 0x00004550) throw new Error('不是 PE 文件');

  const coff = peOff + 4;
  const numSections = b.readUInt16LE(coff + 2);
  const optSize = b.readUInt16LE(coff + 16);
  const opt = coff + 20;
  const magic = b.readUInt16LE(opt);
  const ddOff = opt + (magic === 0x20b ? 112 : 96); // PE32+ / PE32
  const resRva = b.readUInt32LE(ddOff + 2 * 8);

  const sections = [];
  const secOff = opt + optSize;
  for (let i = 0; i < numSections; i += 1) {
    const s = secOff + i * 40;
    sections.push({
      va: b.readUInt32LE(s + 12),
      vsize: b.readUInt32LE(s + 8),
      raw: b.readUInt32LE(s + 20),
      rawSize: b.readUInt32LE(s + 16),
    });
  }
  const rvaToOff = (rva) => {
    for (const s of sections) {
      if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawSize)) return rva - s.va + s.raw;
    }
    return rva;
  };

  const base = rvaToOff(resRva);
  const named = b.readUInt16LE(base + 12);
  const ids = b.readUInt16LE(base + 14);
  const out = [];
  for (let i = 0; i < named + ids; i += 1) {
    const e = base + 16 + i * 8;
    const nameField = b.readUInt32LE(e);
    const offField = b.readUInt32LE(e + 4);
    if (!(nameField & 0x80000000)) {
      const count = countLeaves(b, base, (offField & 0x7fffffff) + base);
      out.push({ id: nameField, name: TYPE_NAMES[nameField] || `TYPE_${nameField}`, count });
    } else {
      out.push({ id: -1, name: '(named)', count: 0 });
    }
  }
  return out;
}

function countLeaves(b, base, dirOff) {
  const named = b.readUInt16LE(dirOff + 12);
  const ids = b.readUInt16LE(dirOff + 14);
  let n = 0;
  for (let i = 0; i < named + ids; i += 1) {
    const e = dirOff + 16 + i * 8;
    const offField = b.readUInt32LE(e + 4);
    if (offField & 0x80000000) n += countLeaves(b, base, (offField & 0x7fffffff) + base);
    else n += 1;
  }
  return n;
}

for (const f of process.argv.slice(2)) {
  try {
    const res = readResources(f);
    const pick = res.filter((r) => ['ICON', 'GROUP_ICON', 'VERSION', 'MANIFEST'].includes(r.name));
    console.log(`\n${f.split(/[\\/]/).pop()}`);
    for (const r of pick) console.log(`   ${r.name.padEnd(11)} 条目 ${r.count}`);
    const total = res.reduce((a, r) => a + r.count, 0);
    console.log(`   资源类型 ${res.length} 种，条目合计 ${total}`);
  } catch (e) {
    console.log(f, '解析失败：', e.message);
  }
}
