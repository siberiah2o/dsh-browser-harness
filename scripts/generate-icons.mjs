/**
 * Zero-dependency PNG Icon Generator using Node's built-in `node:zlib`.
 * Renders crisp anti-aliased rounded-square DeepSeek + AGY Halo icons (16, 32, 48, 128px).
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * (stride + 1);
    raw[rowOffset] = 0; // filter type None
    rgba.copy(raw, rowOffset + 1, y * stride, (y + 1) * stride);
  }

  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function sdRoundedBox(px, py, halfSize, radius) {
  const qx = Math.abs(px) - halfSize + radius;
  const qy = Math.abs(py) - halfSize + radius;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - radius;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy || 1e-6;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  const half = size * 0.45;
  const radius = size * 0.22;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x - center) / half; // -1..1
      const ny = (y - center) / half;

      const dBox = sdRoundedBox(x - center, y - center, half, radius);
      const alpha = Math.max(0, Math.min(1, 0.5 - dBox));

      if (alpha <= 0) {
        rgba[idx + 3] = 0;
        continue;
      }

      // DeepSeek Midnight -> Cyan-Blue-Indigo diagonal gradient
      const gradT = Math.max(0, Math.min(1, (nx + ny + 2) / 4));
      let r = Math.round(14 + gradT * 28);
      let g = Math.round(115 + (1 - gradT) * 70);
      let b = Math.round(235 + (1 - gradT) * 18);

      // Inner AGY glowing border ring
      const borderBand = Math.abs(dBox + size * 0.045);
      if (borderBand < size * 0.035) {
        const glow = 1 - borderBand / (size * 0.035);
        r = Math.min(255, Math.round(r + glow * 95));
        g = Math.min(255, Math.round(g + glow * 115));
        b = 255;
      }

      // Crisp white AI cursor / spark arrow in center
      const d1 = distToSegment(nx, ny, -0.36, -0.38, 0.42, -0.02);
      const d2 = distToSegment(nx, ny, -0.36, -0.38, -0.04, 0.42);
      const d3 = distToSegment(nx, ny, -0.04, 0.42, 0.12, 0.12);
      const d4 = distToSegment(nx, ny, 0.12, 0.12, 0.42, -0.02);
      const strokeW = size <= 16 ? 0.16 : 0.11;
      const minSeg = Math.min(d1, d2, d3, d4);

      // Fill interior of cursor polygon
      const inCursor =
        nx >= -0.36 &&
        ny >= -0.38 &&
        (nx - -0.36) * (-0.02 - -0.38) - (ny - -0.38) * (0.42 - -0.36) <= 0 &&
        (nx - -0.36) * (0.42 - -0.38) - (ny - -0.38) * (-0.04 - -0.36) >= 0 &&
        nx + ny <= 0.42;

      if (inCursor || minSeg < strokeW) {
        const wMix = inCursor ? 0.96 : Math.max(0, 1 - minSeg / strokeW);
        r = Math.round(r * (1 - wMix) + 255 * wMix);
        g = Math.round(g * (1 - wMix) + 255 * wMix);
        b = Math.round(b * (1 - wMix) + 255 * wMix);
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = Math.round(alpha * 255);
    }
  }

  return encodePngRgba(size, size, rgba);
}

export function generateExtensionIcons(outDir) {
  mkdirSync(outDir, { recursive: true });
  for (const size of [16, 32, 48, 128]) {
    const png = renderIcon(size);
    writeFileSync(join(outDir, `icon${size}.png`), png);
  }
}
