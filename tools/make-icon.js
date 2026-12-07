// Draws the "Stremio Ember" icon procedurally and writes ember.ico (16-256px) + ember.png.
// Usage: node make-icon.js <outDir> [bigPngSize]
// No dependencies: shapes are signed-distance fields, 4x4 supersampled, PNG via zlib.

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const OUT = process.argv[2] || __dirname;
const SIZES = [256, 64, 48, 32, 24, 16];
const SS = 4; // supersampling per axis

// ---------- colors ----------
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const BG_TOP = hex("#232326"), BG_BOT = hex("#0b0b0c");
const AMBER = hex("#f2b14a"), EMBER = hex("#ff6a1f");

// ---------- SDFs (coords in 0..1, y down) ----------
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
function sdRoundRect(x, y, half, r) {
  const qx = Math.abs(x - 0.5) - half + r, qy = Math.abs(y - 0.5) - half + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
// rounded equilateral-ish triangle pointing right, via iq's triangle sdf
function sdTri(px, py, p0, p1, p2) {
  const e = [[p1[0] - p0[0], p1[1] - p0[1]], [p2[0] - p1[0], p2[1] - p1[1]], [p0[0] - p2[0], p0[1] - p2[1]]];
  const v = [[px - p0[0], py - p0[1]], [px - p1[0], py - p1[1]], [px - p2[0], py - p2[1]]];
  let d = Infinity, s = 1;
  for (let i = 0; i < 3; i++) {
    const t = clamp((v[i][0] * e[i][0] + v[i][1] * e[i][1]) / (e[i][0] ** 2 + e[i][1] ** 2), 0, 1);
    const dx = v[i][0] - e[i][0] * t, dy = v[i][1] - e[i][1] * t;
    d = Math.min(d, dx * dx + dy * dy);
  }
  const c = (i) => e[i][0] * v[i][1] - e[i][1] * v[i][0];
  s = c(0) > 0 && c(1) > 0 && c(2) > 0 ? -1 : c(0) < 0 && c(1) < 0 && c(2) < 0 ? -1 : 1;
  return Math.sqrt(d) * s;
}

const CX = 0.5, CY = 0.5;
const RING_R = 0.315, RING_W = 0.05;
const GAP_START = -1.05, GAP_END = -0.35; // radians: opening at upper right (y down)
const ang = (a) => [CX + Math.cos(a) * RING_R, CY + Math.sin(a) * RING_R];
const GAP_MID = (GAP_START + GAP_END) / 2;
const SPARK = [CX + Math.cos(GAP_MID) * (RING_R + 0.035), CY + Math.sin(GAP_MID) * (RING_R + 0.035)];

// ---------- v2: flat retro mark ----------
// matte black tile, chunky play triangle sliced into flat sunset bands, light print grain
const TILE = hex("#141313");
const BANDS = ["#ffd166", "#ffa53a", "#ff7629", "#ef4a23", "#c22f1f"].map(hex);
const TRI = [[0.3, 0.215], [0.8, 0.5], [0.3, 0.785]];
const grain = (i, j) => {
  let h = (i * 374761393 + j * 668265263) ^ 0x5bd1e995;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) & 255) / 255 - 0.5;
};

function shadeV2(x, y, px, size, pi, pj) {
  const aa = (d) => clamp(0.5 - d / px, 0, 1);
  const tile = aa(sdRoundRect(x, y, 0.47, 0.16));
  if (tile <= 0) return [0, 0, 0, 0];
  let col = TILE;
  if (size >= 48) col = col.map((v) => v + grain(pi, pj) * 0.03);

  const dTri = sdTri(x, y, ...TRI) - 0.02;
  const inTri = aa(dTri);
  if (inTri > 0) {
    // band index from vertical position inside the triangle
    const top = TRI[0][1] - 0.02, bot = TRI[2][1] + 0.02;
    const t = clamp((y - top) / (bot - top), 0, 0.9999);
    const n = size <= 24 ? 1 : size <= 48 ? 3 : BANDS.length;
    const k = Math.floor(t * n);
    const bandCol = n === 1 ? BANDS[1] : BANDS[Math.round((k * (BANDS.length - 1)) / (n - 1))];
    // gaps between bands (cut out, tile shows through)
    let gapCov = 0;
    if (n > 1) {
      const local = (t * n) % 1, gw = 0.018 / ((bot - top) / n);
      const distEdge = Math.min(local, 1 - local) * ((bot - top) / n);
      gapCov = k === 0 && local < 0.5 ? 0 : k === n - 1 && local > 0.5 ? 0 : clamp(0.5 - (distEdge - gw * ((bot - top) / n) / 2) / px, 0, 1);
    }
    col = mix(col, bandCol, inTri * (1 - gapCov));
  }
  return [...col, tile];
}

// returns [r,g,b,a] for a sample point
function shade(x, y, px) {
  const aa = (d) => clamp(0.5 - d / px, 0, 1); // coverage from distance
  // tile
  const tile = aa(sdRoundRect(x, y, 0.47, 0.2));
  if (tile <= 0) return [0, 0, 0, 0];
  let col = mix(BG_TOP, BG_BOT, clamp(y * 1.1, 0, 1));
  // soft warm glow behind the play button
  const g = Math.exp(-((x - 0.53) ** 2 + (y - 0.5) ** 2) / 0.035);
  col = mix(col, EMBER, g * 0.16);
  // hairline edge
  const edge = aa(Math.abs(sdRoundRect(x, y, 0.47, 0.2) + px * 0.5) - px * 0.5);
  col = mix(col, [1, 1, 1], edge * 0.08);

  // ring (arc with a gap), amber -> ember around the circle
  const a = Math.atan2(y - CY, x - CX);
  const inGap = a > GAP_START && a < GAP_END;
  let dRing = Math.abs(Math.hypot(x - CX, y - CY) - RING_R) - RING_W / 2;
  if (inGap) {
    // round caps at both ends of the arc
    const [ax, ay] = ang(GAP_START), [bx, by] = ang(GAP_END);
    dRing = Math.min(Math.hypot(x - ax, y - ay), Math.hypot(x - bx, y - by)) - RING_W / 2;
  }
  const t = ((a - GAP_END + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI);
  col = mix(col, mix(AMBER, EMBER, t), aa(dRing));

  // spark: small ember dot floating just outside the gap
  const dSpark = Math.hypot(x - SPARK[0], y - SPARK[1]) - 0.03;
  col = mix(col, EMBER, aa(dSpark));

  // play triangle, rounded
  const dTri = sdTri(x, y, [0.425, 0.355], [0.65, 0.5], [0.425, 0.645]) - 0.035;
  col = mix(col, mix(AMBER, [1, 0.93, 0.8], 0.25), aa(dTri));

  return [...col, tile];
}

function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  // tiny sizes: thicker strokes read better, so sample slightly blurred
  const px = (1 / size) * (size <= 24 ? 1.3 : 1);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      let r = 0, g = 0, b = 0, al = 0;
      for (let sj = 0; sj < SS; sj++)
        for (let si = 0; si < SS; si++) {
          const [cr, cg, cb, ca] = shade((i + (si + 0.5) / SS) / size, (j + (sj + 0.5) / SS) / size, px);
          r += cr * ca; g += cg * ca; b += cb * ca; al += ca;
        }
      const o = (j * size + i) * 4, n = SS * SS;
      buf[o + 3] = Math.round((al / n) * 255);
      const k = al > 0 ? 255 / al : 0;
      buf[o] = Math.round(r * k); buf[o + 1] = Math.round(g * k); buf[o + 2] = Math.round(b * k);
    }
  return buf;
}

// ---------- PNG ----------
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- ICO (PNG-compressed entries) ----------
const pngs = SIZES.map((s) => png(s, render(s)));
const header = Buffer.alloc(6); header.writeUInt16LE(1, 2); header.writeUInt16LE(SIZES.length, 4);
let offset = 6 + 16 * SIZES.length;
const dir = SIZES.map((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s;
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(offset, 12);
  offset += pngs[i].length;
  return e;
});
fs.writeFileSync(path.join(OUT, "ember.ico"), Buffer.concat([header, ...dir, ...pngs]));
fs.writeFileSync(path.join(OUT, "ember.png"), pngs[0]);
console.log("wrote", path.join(OUT, "ember.ico"), "and ember.png");

// optional: a big PNG too, e.g. `node make-icon.js docs 512` -> docs/ember-512.png
const BIG = Number(process.argv[3]);
if (BIG > 0) {
  fs.writeFileSync(path.join(OUT, `ember-${BIG}.png`), png(BIG, render(BIG)));
  console.log("wrote", path.join(OUT, `ember-${BIG}.png`));
}
