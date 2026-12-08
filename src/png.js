'use strict';
// A tiny PNG writer for generated images: demo signatures and placeholder scans.
const zlib = require('zlib');

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function canvas(w, h, bg = [0, 0, 0, 0]) {
  const px = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set(bg, i * 4);
  const c = {
    w, h, px,
    dot(x, y, r, col) {
      for (let yy = Math.floor(y - r); yy <= Math.ceil(y + r); yy++) {
        for (let xx = Math.floor(x - r); xx <= Math.ceil(x + r); xx++) {
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          if ((xx - x) ** 2 + (yy - y) ** 2 <= r * r) px.set(col, (yy * w + xx) * 4);
        }
      }
    },
    rect(x, y, rw, rh, col) {
      for (let yy = y; yy < y + rh; yy++) for (let xx = x; xx < x + rw; xx++) if (xx >= 0 && yy >= 0 && xx < w && yy < h) px.set(col, (yy * w + xx) * 4);
    },
    png() {
      const raw = Buffer.alloc((w * 4 + 1) * h);
      for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
      return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    },
  };
  return c;
}
/** A cursive-looking scribble, different for every name. */
function signaturePng(name) {
  const c = canvas(600, 200);
  const ink = [43, 26, 16, 255];
  let s = 0; for (const ch of name) s = (s * 31 + ch.charCodeAt(0)) % 997;
  const loops = 7 + (s % 4); const amp = 26 + (s % 9);
  let prev = null;
  for (let t = 0; t <= loops * Math.PI * 2; t += 0.02) {
    const x = 50 + (t / (loops * Math.PI * 2)) * 470 + 16 * Math.cos(t);
    const y = 105 - amp * Math.sin(t) * (0.7 + 0.3 * Math.sin(t / 3 + s)) + 6 * Math.sin(t / 5);
    if (prev) for (let k = 0; k <= 4; k++) c.dot(prev[0] + ((x - prev[0]) * k) / 4, prev[1] + ((y - prev[1]) * k) / 4, 2.4, ink);
    prev = [x, y];
  }
  for (let x = 70; x < 540; x += 1) c.dot(x, 150 + 4 * Math.sin(x / 40), 1.8, ink);
  return c.png();
}
/** A plain card standing in for a scanned document. It says nothing: it only shows where a scan would go. */
function placeholderScan(head) {
  const c = canvas(640, 400, [246, 239, 227, 255]);
  c.rect(0, 0, 640, 64, head);
  c.rect(32, 96, 150, 180, [214, 201, 180, 255]);
  for (let i = 0; i < 6; i++) c.rect(212, 104 + i * 30, 380 - i * 40, 12, [190, 176, 158, 255]);
  c.rect(32, 320, 576, 14, [190, 176, 158, 255]);
  c.rect(32, 350, 300, 14, [190, 176, 158, 255]);
  return c.png();
}
module.exports = { canvas, signaturePng, placeholderScan };
