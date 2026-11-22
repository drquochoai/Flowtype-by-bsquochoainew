// Generates the app/tray icons as PNG + a multi-size ICO, with no image deps.
// Shape: rounded blue square with a white microphone (signed-distance fields,
// 4x4 supersampled for clean edges at 16 px).
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- signed distance helpers (unit square coordinates) ---
const roundRect = (x, y, cx, cy, hw, hh, r) => {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const capsule = (x, y, cx, y0, y1, r) => {
  const cy = Math.min(Math.max(y, y0), y1);
  return Math.hypot(x - cx, y - cy) - r;
};

function draw(size, { recDot = false, plain = false } = {}) {
  const buf = Buffer.alloc(size * size * 4);
  const S = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let bg = 0, mic = 0, red = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = (px + (sx + 0.5) / S) / size;
          const y = (py + (sy + 0.5) / S) / size;
          if (plain || roundRect(x, y, 0.5, 0.5, 0.48, 0.48, 0.22) <= 0) bg++;
          const body = capsule(x, y, 0.5, 0.27, 0.47, 0.115);
          const ring = Math.abs(Math.hypot(x - 0.5, y - 0.47) - 0.2) - 0.035;
          const arc = y > 0.47 ? ring : 1;
          const stem = roundRect(x, y, 0.5, 0.73, 0.032, 0.06, 0.01);
          const base = roundRect(x, y, 0.5, 0.8, 0.13, 0.032, 0.03);
          if (Math.min(body, arc, stem, base) <= 0) mic++;
          if (recDot && Math.hypot(x - 0.8, y - 0.8) <= 0.19) red++;
        }
      }
      const n = S * S;
      const a = bg / n, m = mic / n, rd = red / n;
      const t = (px + py) / (2 * size);
      // gradient #4da3ff -> #2b7fd4
      let r = 0x4d + (0x2b - 0x4d) * t, g = 0xa3 + (0x7f - 0xa3) * t, b = 0xff + (0xd4 - 0xff) * t;
      r = r * (1 - m) + 255 * m;
      g = g * (1 - m) + 255 * m;
      b = b * (1 - m) + 255 * m;
      let alpha = Math.max(a, m * a);
      if (rd > 0) {
        r = r * (1 - rd) + 0xff * rd;
        g = g * (1 - rd) + 0x3b * rd;
        b = b * (1 - rd) + 0x3b * rd;
        alpha = Math.max(alpha, rd);
      }
      const o = (py * size + px) * 4;
      buf[o] = Math.round(r);
      buf[o + 1] = Math.round(g);
      buf[o + 2] = Math.round(b);
      buf[o + 3] = Math.round(alpha * 255);
    }
  }
  return png(size, buf);
}

function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size;
    dir[o + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...images.map((im) => im.data)]);
}

mkdirSync(`${root}/electron/assets`, { recursive: true });
mkdirSync(`${root}/build`, { recursive: true });
writeFileSync(`${root}/electron/assets/icon.png`, draw(256));
writeFileSync(`${root}/electron/assets/tray.png`, draw(32));
writeFileSync(`${root}/electron/assets/tray-rec.png`, draw(32, { recDot: true }));
writeFileSync(
  `${root}/build/icon.ico`,
  ico([256, 64, 48, 32, 16].map((size) => ({ size, data: draw(size) }))),
);
console.log("icons written: electron/assets/{icon,tray,tray-rec}.png, build/icon.ico");
