/**
 * 零外部依赖 PNG 图标生成脚本（生成 16x16 / 48x48 / 128x128 蓝紫渐变圆角 X 下载图标）
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ICONS_DIR = path.resolve(process.cwd(), 'icons');

/**
 * 计算 CRC32 校验码（PNG Chunk 规范）
 */
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBytes, data, crc]);
}

function encodePng(width, height, rgba) {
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
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * 计算点到线段的最短距离，用于绘制抗锯齿矢量箭头与 X 造型
 */
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/**
 * 渲染单张尺寸为 size x size 的图标 RGBA 数据
 */
function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;
  const stroke = Math.max(1.2, size * 0.085);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;

      // 圆角矩形 SDF
      const qx = Math.abs(x + 0.5 - size / 2) - (size / 2 - radius);
      const qy = Math.abs(y + 0.5 - size / 2) - (size / 2 - radius);
      const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;

      const bgAlpha = Math.max(0, Math.min(1, 0.5 - sdf));
      if (bgAlpha <= 0) {
        buf[idx + 3] = 0;
        continue;
      }

      // 蓝紫渐变背景（#1D9BF0 -> #A855F7）
      const grad = Math.max(0, Math.min(1, (nx * 0.65 + ny * 0.75) * 0.95));
      let r = Math.round(29 + (168 - 29) * grad);
      let g = Math.round(155 + (85 - 155) * grad);
      let b = Math.round(240 + (247 - 240) * grad);

      // 绘制居中的简洁下载箭头 + 托盘（带轻量抗锯齿）
      const px = x + 0.5;
      const py = y + 0.5;
      const dShaft = distToSegment(px, py, size * 0.5, size * 0.22, size * 0.5, size * 0.63);
      const dLeft = distToSegment(px, py, size * 0.5, size * 0.63, size * 0.30, size * 0.45);
      const dRight = distToSegment(px, py, size * 0.5, size * 0.63, size * 0.70, size * 0.45);
      const dBase = distToSegment(px, py, size * 0.25, size * 0.78, size * 0.75, size * 0.78);

      const minDist = Math.min(dShaft, dLeft, dRight, dBase);
      const fgAlpha = Math.max(0, Math.min(1, (stroke * 0.55 - minDist) + 0.5));

      r = Math.round(r * (1 - fgAlpha) + 255 * fgAlpha);
      g = Math.round(g * (1 - fgAlpha) + 255 * fgAlpha);
      b = Math.round(b * (1 - fgAlpha) + 255 * fgAlpha);

      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = Math.round(bgAlpha * 255);
    }
  }

  return buf;
}

fs.mkdirSync(ICONS_DIR, { recursive: true });
for (const size of [16, 48, 128]) {
  const rgba = renderIcon(size);
  const png = encodePng(size, size, rgba);
  const outPath = path.join(ICONS_DIR, `icon${size}.png`);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${png.length} bytes)`);
}
