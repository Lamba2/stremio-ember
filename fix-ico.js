// Rewrites .ico files so every size below 256px is a classic BMP (DIB) entry.
// Windows' LoadImage only accepts PNG data for the 256px entry; PNG-compressed small
// entries fail to load (blank title bar / taskbar icon). 256px entries stay PNG.
// Usage: node fix-ico.js <file.ico> [...]
const fs = require("fs");
const zlib = require("zlib");

function decodePng(buf) {
  let o = 8, w = 0, h = 0, depth = 0, color = 0;
  const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString("ascii", o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; color = data[9]; if (data[12]) throw new Error("interlaced PNG not supported"); }
    if (type === "IDAT") idat.push(data);
    o += 12 + len;
  }
  const ch = { 6: 4, 2: 3 }[color];
  if (depth !== 8 || !ch) throw new Error(`unsupported PNG (depth ${depth}, color ${color})`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch, out = Buffer.alloc(w * h * 4), prev = Buffer.alloc(stride), cur = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    raw.copy(cur, 0, y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = cur[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      out[i] = cur[x * ch]; out[i + 1] = cur[x * ch + 1]; out[i + 2] = cur[x * ch + 2]; out[i + 3] = ch === 4 ? cur[x * ch + 3] : 255;
    }
    cur.copy(prev);
  }
  return { w, h, rgba: out };
}

function toDib({ w, h, rgba }) {
  const maskStride = Math.ceil(w / 32) * 4;
  const hdr = Buffer.alloc(40);
  hdr.writeUInt32LE(40, 0); hdr.writeInt32LE(w, 4); hdr.writeInt32LE(h * 2, 8); // height doubled: XOR + AND
  hdr.writeUInt16LE(1, 12); hdr.writeUInt16LE(32, 14);
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = (y * w + x) * 4, d = ((h - 1 - y) * w + x) * 4; // bottom-up, BGRA
    px[d] = rgba[s + 2]; px[d + 1] = rgba[s + 1]; px[d + 2] = rgba[s]; px[d + 3] = rgba[s + 3];
  }
  return Buffer.concat([hdr, px, Buffer.alloc(maskStride * h)]); // AND mask all 0: alpha decides
}

for (const file of process.argv.slice(2)) {
  const b = fs.readFileSync(file);
  const n = b.readUInt16LE(4);
  const entries = [];
  for (let i = 0; i < n; i++) {
    const e = 6 + 16 * i, size = b[e] || 256, len = b.readUInt32LE(e + 8), off = b.readUInt32LE(e + 12);
    let data = b.subarray(off, off + len);
    const isPng = data.readUInt32BE(0) === 0x89504e47;
    if (isPng && size < 256) data = toDib(decodePng(data));
    entries.push({ size, data });
  }
  const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4);
  let offset = 6 + 16 * entries.length;
  const dir = entries.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  fs.writeFileSync(file, Buffer.concat([head, ...dir, ...entries.map((e) => e.data)]));
  console.log(file.split(/[\\/]/).pop(), "->", entries.map((e) => e.size + (e.data.readUInt32BE(0) === 0x89504e47 ? "png" : "bmp")).join(" "));
}
