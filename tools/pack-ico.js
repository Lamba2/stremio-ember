// Packs ember-<size>.png files into one .ico (PNG-compressed entries).
// Usage: node pack-ico.js <pngDir> <out.ico>
const fs = require("fs");
const path = require("path");

const [dir, out] = process.argv.slice(2);
const files = fs.readdirSync(dir).filter((f) => /^ember-\d+\.png$/.test(f));
const entries = files
  .map((f) => ({ size: parseInt(f.match(/\d+/)[0], 10), data: fs.readFileSync(path.join(dir, f)) }))
  .sort((a, b) => b.size - a.size);

const header = Buffer.alloc(6);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(entries.length, 4);
let offset = 6 + 16 * entries.length;
const dirs = entries.map(({ size, data }) => {
  const e = Buffer.alloc(16);
  e[0] = size >= 256 ? 0 : size;
  e[1] = size >= 256 ? 0 : size;
  e.writeUInt16LE(1, 4);
  e.writeUInt16LE(32, 6);
  e.writeUInt32LE(data.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += data.length;
  return e;
});
fs.writeFileSync(out, Buffer.concat([header, ...dirs, ...entries.map((e) => e.data)]));
console.log(`wrote ${out} (${entries.map((e) => e.size).join(", ")})`);
